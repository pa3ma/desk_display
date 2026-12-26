// 組み立てと主ループ。ロジックは core/ と services/ にあり、ここは配線だけ。
import { createTimer } from './core/timer.js';
import { loadSettings, saveSettings, toDurations, personNames } from './core/settings.js';
import { loadNotified, saveNotified } from './core/schedule.js';
import { dueDepartures } from './core/departure.js';
import { toZunda } from './core/zunda.js';
import { loadMessageData, sendMessageOp, shouldShowMessage } from './services/message.js';
import { requestSpeech } from './services/speech.js';
import { validateReminder, loadReminders, saveReminders, dueReminders, reminderKey, MAX_REMINDERS } from './core/reminders.js';
import { jstDayStart } from './core/week.js';
import { tomorrowEvents } from './core/tomorrow.js';
import {
  loadPacking, savePacking, addOption, addOptionToRow, removeOption, addRow, setRowItem, setRowCheck, setRowCount,
  removeRow, prunePacking, savePackage, applyPackage, rowsFor,
} from './core/packing.js';
import { isNight } from './core/night.js';
import { newlyReached } from './core/goal.js';
import { plugDecision, loadPowerState, savePowerState, powerTrusted } from './core/power.js';
import { syncPacking, resetPackingBase } from './services/packingSync.js';
import { createCachedSource } from './services/cache.js';
import { loadWeather } from './services/weather.js';
import { loadCalendar } from './services/calendar.js';
import { sendPlug, sendHeartbeat } from './services/plug.js';
import { loadPointsData, sendPointsOp, isPointsData } from './services/points.js';
import { nextRefreshDelay, withTimeout } from './services/refresh.js';
import { createNotifier } from './ui/notify.js';
import { createReader } from './ui/reader.js';
import { createDimmer } from './ui/dim.js';
import {
  renderHome, renderWeek, renderWeather, renderTimer, renderTabs, renderSettings, readSettingsForm,
  renderPowerStatus, renderReminderList, renderReminderErrors, readReminderForm, resetReminderForm,
  renderPacking, renderPackingError, ADD_CHOICE, renderHomePoints, renderPoints, renderGoalOverlay, renderMessage,
} from './ui/views.js';
import { formatEventTime, formatClock } from './ui/format.js';

const FETCH_TIMEOUT_MS = 20000;
const FLASH_MS = 1600;
const TOAST_MS = 60000;
const RETURN_HOME_MS = 2 * 60000;
const NIGHT_DIM_MS = 30000;
const POWER_CHECK_MS = 60000;
const HEARTBEAT_MS = 10 * 60000;
const BATTERY_WAIT_MS = 10000;
const POWER_BUSY_LIMIT_MS = 90000;
const SCREENS = ['home', 'week', 'packing', 'points', 'message', 'weather', 'settings', 'timer'];
const demo = new URLSearchParams(location.search).has('demo');

function memoryStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } };
}

// localStorage が使えない環境でも止まらないようにする
function deviceStorage() {
  try {
    localStorage.setItem('desk.probe', '1');
    localStorage.removeItem('desk.probe');
    return localStorage;
  } catch {
    return memoryStorage();
  }
}

// ---- デモ表示（?demo=1）: 通信せず、固定の時刻とサンプルで描く。画面確認用 ----
// ?demo=1&at=evening は、明日のカードが出る夕方の画面
const DEMO_NOW = Date.parse(new URLSearchParams(location.search).get('at') === 'evening' ? '2026-11-12T18:05:00+09:00' : '2026-11-12T14:05:00+09:00');
function demoData() {
  const H = 3600e3;
  const base = Date.parse('2026-11-12T00:00:00+09:00');
  const codes = [2, 2, 3, 61, 61, 3];
  const hours = Array.from({ length: 48 }, (_, i) => ({
    timeMs: base + i * H, tempC: 16 - Math.abs(14 - (i % 24)) * 0.6, code: codes[i % codes.length], pop: (i * 13) % 90,
  }));
  const ev = (id, title, startH, lengthH, allDay = false) => ({ id, title, startMs: base + startH * H, endMs: base + (startH + lengthH) * H, allDay });
  const reminders = [
    { id: 'r1', title: '燃えるゴミ', weekdays: [2, 5], time: '08:00' },
    { id: 'r2', title: '植物の水やり', weekdays: [0, 3, 6], time: '19:30' },
  ];
  return {
    settings: { ...loadSettings(memoryStorage()), latitude: 35.68, longitude: 139.76, relayUrl: 'https://script.google.com/demo', plugEnabled: true },
    timerState: { phase: 'work', status: 'running', endsAt: DEMO_NOW + 18 * 60000 + 42000, remainingMs: 0, completedWork: 2 },
    reminders,
    battery: { level: 62, charging: true },
    points: {
      items: [
        { id: 'd1', title: '言われてすぐ行動できた', points: 1 },
        { id: 'd2', title: '言われてすぐ行動できなかった', points: -1 },
        { id: 'd3', title: '自分で考えて行動できた', points: 1 },
        { id: 'd4', title: '自分で考えて行動できなかった', points: -1 },
        { id: 'd5', title: 'タイマーで行動できた', points: 1 },
        { id: 'd6', title: 'タイマーで行動できなかった', points: -1 },
        { id: 'd7', title: 'まみぞうにほめられた', points: 3 },
        { id: 'd8', title: 'まみぞうに怒られた', points: -3 },
      ],
      scores: [12, 9],
      goals: [
        { title: 'シール', points: 5 }, { title: '文房具', points: 10 }, { title: '映画', points: 20 },
        { title: 'プール', points: 35 }, { title: '遊園地', points: 50 },
      ],
      history: [
        [0, '自分で考えて行動できた', 1, 5], [1, 'まみぞうにほめられた', 3, 40], [1, 'タイマーで行動できなかった', -1, 130],
        [0, '言われてすぐ行動できなかった', -1, 1500], [1, '得点を使った', -15, 1600],
      ].map(([who, title, points, minutesAgo], i) => ({ id: `h${i}`, who, title, points, atMs: DEMO_NOW - minutesAgo * 60000 })),
    },
    weather: { data: { current: { tempC: 16.4, code: 2 }, hours, tomorrow: { code: 63, maxC: 13.1, minC: 9.9 } }, updatedAt: DEMO_NOW - 5 * 60000, error: false },
    calendar: {
      data: [
        ev('d1', '設計レビュー', 14.5, 1),
        ev('d2', '部品の受け取り（長い題名は末尾を省略して表示します）', 34, 1),
        ev('d3', '歯医者', 63, 1),
        ev('d4', '出張', 96, 48, true),
        ev('d5', '定例会議', 106, 1),
        ev('d6', '夜間メンテナンス', 140, 5),
        ev('d7', '週次の振り返り', 155, 1),
        ev('d8', '練習試合（午前）', 24 * 11 + 9, 3),
        ev('d9', '大会', 24 * 18 + 8, 9),
        ev('d10', '通常練習', 24 * 21 + 18, 2),
        ev('d11', '歯科検診', 24 * 26 + 10, 1),
        ev('d12', '年末の大掃除', 24 * 29, 24, true),
      ],
      updatedAt: DEMO_NOW - 5 * 60000, error: false,
    },
  };
}

// 持ち物のサンプル（予定 d1 と d2 に入れておく）
function demoPacking() {
  const list = (startMs, rows) => ({ startMs, rows });
  const row = (item, c1, c2) => ({ item, c1, c2 });
  return {
    options: ['水筒', 'タオル', '上履き', '傘', '保険証'],
    lists: {
      d1: list(Date.parse('2026-11-12T14:30:00+09:00'), [row('水筒', true, false), row('保険証', false, false)]),
      d2: list(Date.parse('2026-11-13T10:00:00+09:00'), [row('タオル', false, true), row('上履き', false, true), row('', false, false)]),
    },
  };
}

const demoState = demo ? demoData() : null;
const now = demo ? () => DEMO_NOW : () => Date.now();
const storage = demo
  ? memoryStorage({
    'desk.timer': JSON.stringify(demoState.timerState),
    'desk.reminders': JSON.stringify(demoState.reminders),
    'desk.packing': JSON.stringify(demoPacking()),
  })
  : deviceStorage();

let settings = demo ? demoState.settings : loadSettings(storage);
let reminders = loadReminders(storage);
const timer = createTimer({ now, durations: toDurations(settings), storage });

const timedFetch = withTimeout((url, options) => fetch(url, options), FETCH_TIMEOUT_MS);

const weatherSource = demo
  ? { refresh: async () => demoState.weather, current: () => demoState.weather }
  : createCachedSource({
    key: 'desk.cache.weather', storage, now,
    load: () => loadWeather(settings, timedFetch),
    validate: (d) => Boolean(d && d.current && Array.isArray(d.hours) && d.tomorrow),
  });
const calendarSource = demo
  ? { refresh: async () => demoState.calendar, current: () => demoState.calendar }
  : createCachedSource({
    key: 'desk.cache.calendar', storage, now,
    load: () => loadCalendar(settings, timedFetch),
    validate: Array.isArray,
  });

let notified = loadNotified(storage, now());
let packing = prunePacking(loadPacking(storage), now());
// 行の中で新しい持ち物を書いている途中の行（保存はしない）
let packingAdding = null;
// パッケージ操作の結果の表示と、予定ごとに選んでいる大分類（保存はしない）
let packageNotice = null;
const packageSelected = {};
// 開いている予定の表（保存はしない。再読み込みすると閉じる）
const packingOpen = new Set();

// 持ち物の変更を保存して画面に反映する。保存できなければ変えない
function commitPacking(next, keepNotice = false) {
  if (!keepNotice) packageNotice = null;
  const pruned = prunePacking(next, now());
  if (!savePacking(storage, pruned).ok) return;
  packing = pruned;
  frame();
  schedulePackingSync();
}

// ---- 持ち物の同期（中継を通して、ほかの端末と同じ内容にする） ----
const PACKING_SYNC_MS = 60000;
const PACKING_PUSH_DELAY_MS = 1500;
let packingSyncText = '';
let packingSyncBusy = false;
let nextPackingSyncAt = 0;
function schedulePackingSync(delayMs = PACKING_PUSH_DELAY_MS) {
  nextPackingSyncAt = Math.min(nextPackingSyncAt, now() + delayMs);
}
async function packingSyncTick() {
  // 新しい持ち物を書いている途中は、行がずれないように待つ
  if (demo || packingSyncBusy || packingAdding || document.visibilityState !== 'visible' || now() < nextPackingSyncAt) return;
  packingSyncBusy = true;
  nextPackingSyncAt = now() + PACKING_SYNC_MS;
  const url = settings.relayUrl;
  const result = await syncPacking({
    settings, storage, getLocal: () => packing, fetchFn: timedFetch, nowMs: now(),
  });
  packingSyncBusy = false;
  if (settings.relayUrl !== url) { resetPackingBase(storage); nextPackingSyncAt = 0; return; }
  if (result.status === 'ok') {
    packingSyncText = `ほかの端末と同期済み（${formatClock(now())}）`;
    if (JSON.stringify(result.data) !== JSON.stringify(packing) && savePacking(storage, result.data).ok) packing = result.data;
  } else if (result.status === 'outdated') packingSyncText = '中継が古いため、ほかの端末と同期できません（手順書 2-2）';
  else if (result.status === 'error') packingSyncText = 'ほかの端末と同期できません（つながり次第やり直します）';
  else packingSyncText = '';
  frame();
}

// ---- 得点 ----
const POINTS_REFRESH_MS = 60000;
let pointsOutdated = false;
let pointsBusy = false;
let pointsStatus = '';
let nextPointsAt = 0;
let pointsFetching = false;
// 送信より前に始めた読み込みの結果で、送信後の表示を古い値に戻さないための番号
let pointsVersion = 0;
let pointsView = null;
const validPoints = (d) => Boolean(d) && typeof d.canEdit === 'boolean' && isPointsData(d.data);
let pointsSource = createPointsSource();
function createPointsSource() {
  const version = pointsVersion;
  return createCachedSource({
    key: 'desk.cache.points', storage, now, validate: validPoints,
    load: async () => {
      try {
        const result = await loadPointsData(settings, timedFetch);
        if (version !== pointsVersion) throw new Error('古い読み込み');
        pointsOutdated = false;
        return result;
      } catch (error) {
        if (error.code === 'outdated') pointsOutdated = true;
        throw error;
      }
    },
  });
}
function currentPoints() {
  if (demo) return { data: { canEdit: true, data: demoState.points }, error: false };
  return pointsView ?? pointsSource.current();
}
function setPointsView(value) {
  pointsView = value;
  if (value.data) storage.setItem('desk.cache.points', JSON.stringify({ data: value.data, updatedAt: now() }));
}
async function pointsTick() {
  if (demo || !settings.relayUrl || pointsFetching || pointsBusy || document.visibilityState !== 'visible' || now() < nextPointsAt) return;
  pointsFetching = true;
  nextPointsAt = now() + POINTS_REFRESH_MS;
  const version = pointsVersion;
  const result = await pointsSource.refresh();
  pointsFetching = false;
  if (version === pointsVersion) pointsView = result;
  else nextPointsAt = 0;
  frame();
}
const POINTS_ERRORS = {
  conflict: '得点が変わっていたので、使っていません。最新の得点を確かめてください',
  too_many: '項目は12件までです',
  not_found: 'ほかの端末で変わっていました。最新の内容にしました',
  bad_request: '項目は20文字まで、点数は−99〜99（0以外）で入れてください',
  network: '送れたか分かりません。「最近の記録」を確かめてから、もう一度押してください',
};
const GOAL_ERRORS = {
  conflict: '得点か目標が変わっていたので、交換していません。最新の内容を確かめてください',
  bad_request: 'ごほうびは20文字まで、点数は1〜999で、段階ごとに違う数を入れてください',
  network: '送れたか分かりません。上の得点と目標を確かめてから、もう一度押してください',
};
async function runPointsOp(op, done, errors = POINTS_ERRORS) {
  if (pointsBusy || demo) return false;
  pointsBusy = true;
  pointsStatus = '送っています…';
  pointsVersion += 1;
  pointsSource = createPointsSource();
  frame();
  const result = await sendPointsOp(settings, op, timedFetch);
  pointsBusy = false;
  if (result.ok) {
    pointsStatus = done;
    setPointsView({ data: { canEdit: result.canEdit, data: result.data }, error: false });
  } else {
    pointsStatus = errors[result.error] ?? '記録できませんでした';
  }
  nextPointsAt = result.ok ? now() + POINTS_REFRESH_MS : 0;
  frame();
  return result.ok;
}
// 全角の数字と記号も受け付ける
const toPoints = (text) => {
  const normalized = String(text).normalize('NFKC').replace(/−/g, '-').trim();
  return /^[+-]?\d+$/.test(normalized) ? Number(normalized) : NaN;
};

// 目標の段階に届いたら、見るだけの端末（タブレット）で1回だけお祝いする。伝言が出ている間は、読み終わるまで待つ
const GOAL_SEEN_KEY = 'desk.goalSeen';
let goalWinners = []; // { who, title, points }
let goalUntil = 0;
const goalVisible = () => goalWinners.length > 0;
function checkGoals(nowMs) {
  const view = currentPoints().data;
  if (goalVisible() && nowMs >= goalUntil) goalWinners = [];
  if (!view || view.canEdit || messageVisible()) return;
  const saved = storage.getItem(GOAL_SEEN_KEY);
  let seen = null;
  try { seen = JSON.parse(saved); } catch { /* 壊れていたら初めてとして扱う */ }
  const result = newlyReached(seen, view.data);
  const text = JSON.stringify(result.seen);
  if (text !== saved) storage.setItem(GOAL_SEEN_KEY, text);
  // 出ている間に取り消しや交換があったら閉じる
  goalWinners = goalWinners.filter((w) => view.data.scores[w.who] >= w.points);
  if (result.winners.length === 0) return;
  goalWinners = [...goalWinners.filter((w) => !result.winners.some((n) => n.who === w.who)), ...result.winners].sort((a, b) => a.who - b.who);
  goalUntil = nowMs + TOAST_MS;
  notifier.notify('goal');
}

// ---- 伝言 ----
const MESSAGE_REFRESH_MS = 30000;
let messageView = null;
let messageDismissed = null; // この端末で「読んだ」を押した伝言
let messageReadPending = null; // 中継に届いていない「読んだ」
let messageStatus = '';
let messageVoice = ''; // 読み上げの状態
let messageBusy = false;
let messageFetching = false;
let messageVersion = 0; // 古い読み込みで表示を戻さないための番号
let nextMessageAt = 0;

const messageVisible = () => shouldShowMessage(messageView, now()) && messageView.message.id !== messageDismissed;

async function messageTick() {
  if (demo || !settings.relayUrl || messageFetching || messageBusy || document.visibilityState !== 'visible' || now() < nextMessageAt) return;
  messageFetching = true;
  nextMessageAt = now() + MESSAGE_REFRESH_MS;
  const version = messageVersion;
  try {
    if (messageReadPending) {
      const sent = await sendMessageOp(settings, { op: 'read', id: messageReadPending }, timedFetch);
      if (sent.ok || sent.error === 'not_found') messageReadPending = null;
    }
    const view = await loadMessageData(settings, timedFetch);
    if (version === messageVersion) messageView = view;
  } catch (error) {
    if (error.code === 'outdated' && currentScreen() === 'message') messageStatus = '中継が古いため使えません';
  }
  messageFetching = false;
  frame();
}

async function sendMessage(text) {
  if (messageBusy || demo || !text.trim()) return false;
  messageBusy = true;
  messageVersion += 1;
  messageStatus = '送っています…';
  frame();
  const result = await sendMessageOp(settings, { op: 'send', text }, timedFetch);
  messageBusy = false;
  if (result.ok) messageView = { canSend: result.canSend, message: result.message };
  messageStatus = result.ok ? '送りました' : '送れたか分かりません。下の「最後の伝言」を確かめてください';
  nextMessageAt = result.ok ? now() + MESSAGE_REFRESH_MS : 0;
  frame();
  return result.ok;
}

// ---- 通知 ----
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const reader = createReader({
  audio: new Audio(),
  makeSpeech: (text) => requestSpeech(toZunda(text), { fetchFn: timedFetch, wait }),
  wait,
  onState: (state) => { messageVoice = state; },
});
let flashTimeout = 0;
function flash(kind) {
  reader.stop(); // 次の通知音と重ねない
  dimmer.touch(); // 暗くなっていたら明るさを戻してから知らせる
  document.body.dataset.flash = kind;
  clearTimeout(flashTimeout);
  flashTimeout = setTimeout(() => { delete document.body.dataset.flash; }, FLASH_MS);
}
const notifier = createNotifier({
  audioContextFactory: () => new (window.AudioContext || window.webkitAudioContext)(),
  flash,
  onStateChange: () => updateSoundHint(),
  loadVoice: async (kind) => {
    const response = await fetch(`assets/voice/${kind}.mp3`);
    if (!response.ok) throw new Error(`voice ${response.status}`);
    return response.arrayBuffer();
  },
});

const toast = document.getElementById('toast');
let toastTimeout = 0;
function showToast(text) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => { toast.hidden = true; }, TOAST_MS);
}
toast.addEventListener('click', () => { toast.hidden = true; });

const soundHint = document.getElementById('sound-hint');
function updateSoundHint() { soundHint.hidden = demo || notifier.isUnlocked(); }

// ---- 減光と、操作がないときのホームへの復帰 ----
const dimmer = createDimmer({
  now,
  afterMs: settings.dimAfterMin * 60000,
  onChange: (dimmed) => document.body.classList.toggle('dim', dimmed),
});

let lastInteraction = now();
for (const type of ['pointerdown', 'keydown', 'input']) {
  document.addEventListener(type, () => { dimmer.touch(); lastInteraction = now(); }, true);
}
// 画面に触れたら、鳴っている通知音か読み上げを止める（気付いた合図）
document.addEventListener('pointerdown', () => { notifier.silence(); reader.touch(); }, true);
// 音の許可は「指を離した」操作でないと通らないブラウザがあるため click で行う。
// 実際に音が出せる状態になるまで、タッチのたびに試す。
document.addEventListener('click', () => {
  if (!notifier.isUnlocked()) { notifier.unlock(); reader.unlock(); updateSoundHint(); }
  requestWakeLock();
}, true);

// ---- 画面を消さない（対応ブラウザのみ。失敗しても無視） ----
let wakeLock = null;
let wakeLockPending = false;
async function requestWakeLock() {
  if (wakeLock || wakeLockPending || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  wakeLockPending = true;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { wakeLock = null; }
  wakeLockPending = false;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { requestWakeLock(); nextPackingSyncAt = 0; nextPointsAt = 0; nextMessageAt = 0; frame(); refreshDue(); }
});

// ---- 電池と充電の自動制御 ----
// 方針: 迷ったら「プラグを入れる」側に倒す。電池の値を信用できないときは自動制御をやめ、
// プラグを入れてから生存連絡も止める（中継の安全策が、入れたままにする）。
let battery = demo ? demoState.battery : null; // { level: 0〜100, charging }
let batteryUnavailable = false;
let lastBatteryEventMs = now();                 // 電池の値が最後に変わった時刻
let powerLast = loadPowerState(storage);        // 最後に成功した指示
let powerFailed = false;                        // 最後の指示が中継に届かなかった
let powerBusy = false;
let powerBusySince = 0;
let offResends = 0;                             // 「切」を送り直しても充電中のままだった回数
let powerSuspended = false;                     // 値を信用できないため自動制御を止めた
let suspendOnSent = false;                      // 止めたときの「入」が届いた
let nextPowerCheckAt = 0;
let nextHeartbeatAt = 0;

function startBattery() {
  if (demo) return;
  if (typeof navigator.getBattery !== 'function') { batteryUnavailable = true; return; }
  // 返事がないまま時間がたったら、読めないものとして扱う（後で値が届けば戻す）
  setTimeout(() => { if (battery === null) batteryUnavailable = true; }, BATTERY_WAIT_MS);
  navigator.getBattery().then((manager) => {
    const read = () => {
      const level = Number(manager.level);
      if (!Number.isFinite(level) || level < 0 || level > 1) {
        battery = null;
        batteryUnavailable = true;
        return;
      }
      const next = { level: Math.round(level * 100), charging: Boolean(manager.charging) };
      if (!battery || battery.level !== next.level || battery.charging !== next.charging) lastBatteryEventMs = now();
      if (next.charging === false) offResends = 0; // 切れて充電が止まった
      battery = next;
      batteryUnavailable = false;
      evaluatePower();
    };
    manager.addEventListener('levelchange', read);
    manager.addEventListener('chargingchange', read);
    read();
  }).catch(() => { batteryUnavailable = true; });
}

function powerActive() {
  return !demo && settings.plugEnabled && settings.relayUrl !== '' && battery !== null && !batteryUnavailable;
}

// 中継への指示。成功したら true
async function command(state) {
  if (powerBusy && now() - powerBusySince < POWER_BUSY_LIMIT_MS) return false;
  powerBusy = true;
  powerBusySince = now();
  let ok = false;
  try { ok = await sendPlug(settings, state, timedFetch); } catch { ok = false; }
  powerBusy = false;
  powerFailed = !ok;
  if (ok) {
    powerLast = { state, atMs: now() };
    savePowerState(storage, powerLast);
    nextHeartbeatAt = now() + HEARTBEAT_MS; // 指示も生存連絡を兼ねる
  }
  return ok;
}

async function evaluatePower() {
  nextPowerCheckAt = now() + POWER_CHECK_MS;
  if (!powerActive()) return;
  if (powerSuspended) {
    if (!suspendOnSent) suspendOnSent = await command('on');
    return;
  }
  if (!powerTrusted({ nowMs: now(), lastBatteryEventMs, last: powerLast, offResends })) {
    powerSuspended = true;
    suspendOnSent = await command('on');
    return;
  }
  const decision = plugDecision({
    level: battery.level, charging: battery.charging, low: settings.plugLow, high: settings.plugHigh,
    last: powerLast, nowMs: now(),
  });
  if (decision === null) return;
  const resend = powerLast !== null && powerLast.state === decision;
  if (await command(decision)) offResends = decision === 'off' && resend ? offResends + 1 : 0;
}

// 生存連絡は、画面が表示されていて、電池の値を信用できるときだけ送る。
// 画面が隠れて電池の値が止まっている間に生存連絡だけ続くと、中継の安全策が働かなくなるため。
async function powerTick() {
  if (!powerActive()) return;
  if (now() >= nextPowerCheckAt) evaluatePower();
  if (powerSuspended || document.visibilityState !== 'visible') return;
  if (!powerTrusted({ nowMs: now(), lastBatteryEventMs, last: powerLast, offResends })) return;
  if (now() >= nextHeartbeatAt) {
    nextHeartbeatAt = now() + HEARTBEAT_MS;
    sendHeartbeat(settings, timedFetch);
  }
}

function resumePower() {
  powerSuspended = false;
  suspendOnSent = false;
  offResends = 0;
  lastBatteryEventMs = now();
  nextPowerCheckAt = 0;
  nextHeartbeatAt = 0;
}

function powerStatusText() {
  if (batteryUnavailable) return 'この端末では電池の残量を読めないため、自動制御は行いません。プラグは入れたままにしてください。';
  const parts = [battery ? `残量 ${battery.level}%${battery.charging ? '（充電中）' : ''}` : '電池の状態を確認しています'];
  if (!settings.plugEnabled) parts.push('自動制御は無効です');
  else if (!settings.relayUrl) parts.push('Googleカレンダーの中継URLを入れると使えます');
  if (powerSuspended) {
    parts.push('電池の値が変わらないか、充電の状態と合わないため、自動制御を止めました（プラグは入れてあります）。'
      + 'ホームの残量がタブレット本体の表示と合っているか確かめてから「保存する」を押すと再開します');
  }
  if (powerLast) parts.push(`最後の指示: ${powerLast.state === 'on' ? '入' : '切'}（${formatClock(powerLast.atMs)}）`);
  if (powerFailed) parts.push('指示が中継に届いていません。中継の更新と SwitchBot の設定を確認してください');
  return parts.join('　');
}

// ---- 画面の切り替え（#home / #week / #weather / #settings / #timer） ----
function currentScreen() {
  const name = location.hash.replace('#', '');
  return SCREENS.includes(name) ? name : 'home';
}
function applyScreen() {
  const screen = currentScreen();
  document.body.dataset.screen = screen;
  lastInteraction = now();
  if (screen === 'packing') nextPackingSyncAt = 0;
  if (screen === 'points' || screen === 'home') nextPointsAt = 0;
  if (screen === 'message') nextMessageAt = 0;
  messageStatus = '';
  pointsStatus = '';
  renderTabs(document, screen);
  if (screen === 'settings') {
    renderSettings(document, { values: settings });
    renderReminderList(document, reminders);
    renderReminderErrors(document);
  }
  frame();
}
window.addEventListener('hashchange', applyScreen);

function returnHomeIfIdle(screen, snap) {
  const leaves = screen === 'week' || screen === 'weather' || (screen === 'timer' && snap.status === 'idle');
  if (leaves && now() - lastInteraction >= RETURN_HOME_MS) location.hash = '#home';
}

// ---- 操作 ----
document.getElementById('t-toggle').addEventListener('click', () => {
  if (timer.snapshot().status === 'running') timer.pause(); else timer.start();
  frame();
});
document.getElementById('t-reset').addEventListener('click', () => { timer.reset(); frame(); });
document.getElementById('t-skip').addEventListener('click', () => { timer.skip(); frame(); });

// 明日のカードから持ち物を開いたときは、明日の予定の表を開いておく
document.getElementById('home-tomorrow').addEventListener('click', () => {
  for (const event of tomorrowEvents(calendarSource.current().data ?? [], now())) packingOpen.add(event.id);
});

document.getElementById('settings-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = readSettingsForm(document);
  const result = saveSettings(storage, input);
  if (!result.ok) { renderSettings(document, { values: input, errors: result.errors }); return; }
  if (result.settings.relayUrl !== settings.relayUrl) {
    resetPackingBase(storage);
    // 別の中継の得点と操作権限を持ち越さない
    storage.setItem('desk.cache.points', 'null');
    pointsVersion += 1;
    pointsSource = createPointsSource();
    pointsView = null;
    pointsOutdated = false;
    pointsStatus = '';
    messageVersion += 1;
    messageView = null;
    messageReadPending = null;
  }
  nextMessageAt = 0;
  nextPointsAt = 0;
  settings = result.settings;
  nextPackingSyncAt = 0;
  timer.setDurations(toDurations(settings));
  resumePower();
  location.hash = '#home';
  refreshAll();
});

document.getElementById('rem-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const checked = validateReminder(readReminderForm(document));
  if (!checked.ok) { renderReminderErrors(document, checked.errors); return; }
  const next = [...reminders, checked.reminder];
  if (next.length > MAX_REMINDERS || !saveReminders(storage, next).ok) {
    renderReminderErrors(document, { title: `登録できるのは${MAX_REMINDERS}件までです` });
    return;
  }
  reminders = next;
  resetReminderForm(document);
  renderReminderErrors(document);
  renderReminderList(document, reminders);
});

document.getElementById('rem-list').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-id]');
  if (!button) return;
  const next = reminders.filter((r) => r.id !== button.dataset.id);
  if (!saveReminders(storage, next).ok) return;
  reminders = next;
  renderReminderList(document, reminders);
});

// ---- 持ち物 ----
const packingScreen = document.getElementById('screen-packing');
packingScreen.addEventListener('change', (event) => {
  const el = event.target;
  if (el.dataset.packageFor) {
    packageSelected[el.dataset.packageFor] = el.value;
    return;
  }
  const eventId = el.dataset.event;
  if (!eventId) return;
  const index = Number(el.dataset.index);
  if (el.dataset.field === 'item' && el.value === ADD_CHOICE) {
    packingAdding = { eventId, index };
    frame();
    return;
  }
  if (el.dataset.field === 'item') {
    packingAdding = null;
    commitPacking(setRowItem(packing, eventId, index, el.value));
  } else if (el.dataset.field === 'c1' || el.dataset.field === 'c2') {
    commitPacking(setRowCheck(packing, eventId, index, el.dataset.field, el.checked));
  } else if (el.dataset.field === 'count') {
    commitPacking(setRowCount(packing, eventId, index, el.value));
  }
});
packingScreen.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'cancel-add') {
    packingAdding = null;
    frame();
    return;
  }
  if (action === 'remove-option') {
    commitPacking(removeOption(packing, button.dataset.option));
    return;
  }
  const eventId = button.dataset.event;
  if (action === 'toggle-event') {
    if (packingOpen.has(eventId)) packingOpen.delete(eventId);
    else packingOpen.add(eventId);
    frame();
    return;
  }
  if (action === 'apply-package' || action === 'save-package') {
    const name = button.closest('.pack-package').querySelector('select').value;
    packageSelected[eventId] = name;
    const target = calendarSource.current().data?.find((e) => e.id === eventId);
    if (!target) return;
    if (action === 'apply-package') {
      const result = applyPackage(packing, { id: target.id, startMs: target.startMs }, name);
      packageNotice = {
        eventId,
        error: !result.ok,
        text: !result.ok ? result.error : result.added > 0 ? `${name}の持ち物を${result.added}件追加しました` : '追加する持ち物はありません（すべて入っています）',
      };
      if (result.ok && result.added > 0) commitPacking(result.data, true);
      else frame();
    } else {
      const result = savePackage(packing, name, rowsFor(packing, eventId));
      packageNotice = {
        eventId,
        error: !result.ok,
        text: result.ok ? `${name}のパッケージに${result.data.packages[name].length}件を保存しました` : result.error,
      };
      if (result.ok) commitPacking(result.data, true);
      else frame();
    }
    return;
  }
  if (action === 'add-row') {
    const target = calendarSource.current().data?.find((e) => e.id === eventId);
    if (!target) return;
    const result = addRow(packing, { id: target.id, startMs: target.startMs });
    if (result.ok) commitPacking(result.data);
  } else if (action === 'remove-row') {
    commitPacking(removeRow(packing, eventId, Number(button.dataset.index)));
  }
});
packingScreen.addEventListener('submit', (event) => {
  const form = event.target;
  if (!form.classList.contains('pack-new')) return;
  event.preventDefault();
  const eventId = form.dataset.event;
  const index = Number(form.dataset.index);
  const result = addOptionToRow(packing, eventId, index, form.elements.name.value);
  if (!result.ok) {
    packingAdding = { eventId, index, value: form.elements.name.value, error: result.error };
    frame();
    return;
  }
  packingAdding = null;
  commitPacking(result.data);
});
document.getElementById('pack-opt-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const result = addOption(packing, form.elements.name.value);
  renderPackingError(document, result.ok ? '' : result.error);
  if (!result.ok) return;
  form.elements.name.value = '';
  commitPacking(result.data);
});

// ---- 得点の操作 ----
const pointsScreen = document.getElementById('screen-points');
pointsScreen.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'award') {
    const who = Number(button.dataset.who);
    runPointsOp({ op: 'award', who, itemId: id }, `${personNames(settings)[who]}に記録しました`);
  } else if (action === 'use') {
    const who = Number(button.dataset.who);
    const score = Number(button.dataset.score);
    const question = score > 0 ? `${personNames(settings)[who]}の${score}点を使って0点にしますか？` : `${personNames(settings)[who]}の得点（${score}点）を0点に戻しますか？`;
    if (window.confirm(question)) runPointsOp({ op: 'use', who, score }, `${personNames(settings)[who]}の得点を0にしました`);
  } else if (action === 'undo') {
    runPointsOp({ op: 'undo', entryId: id }, '取り消しました');
  } else if (action === 'goal_claim') {
    const who = Number(button.dataset.who);
    const { title } = button.dataset;
    const score = Number(button.dataset.score);
    const points = Number(button.dataset.points);
    const name = personNames(settings)[who];
    if (window.confirm(`${name}の${points}点を「${title}」と交換しますか？（残り${score - points}点）`)) runPointsOp({ op: 'goal_claim', who, score, title, points }, `${name}の${points}点を交換しました`, GOAL_ERRORS);
  } else if (action === 'item_delete') {
    if (window.confirm('この項目を削除しますか？（記録と得点は残ります）')) runPointsOp({ op: 'item_delete', id }, '削除しました');
  } else if (action === 'item_update') {
    const row = button.closest('.pt-item');
    runPointsOp({ op: 'item_update', id, title: row.querySelector('[name=title]').value, points: toPoints(row.querySelector('[name=points]').value) }, '保存しました');
  }
});
document.getElementById('pt-add').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const ok = await runPointsOp({ op: 'item_add', title: form.elements.title.value, points: toPoints(form.elements.points.value) }, '追加しました');
  if (ok) form.reset();
});

document.getElementById('pt-goals-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const goals = [...event.currentTarget.querySelectorAll('.pt-item')].map((row) => ({
    title: row.querySelector('[name=title]').value.trim(), points: row.querySelector('[name=points]').value.trim(),
  })).filter((goal) => goal.title !== '' || goal.points !== '').map((goal) => ({ ...goal, points: toPoints(goal.points) }));
  runPointsOp({ op: 'goals_set', goals }, '目標を保存しました', GOAL_ERRORS);
});

// ---- 伝言の操作 ----
document.getElementById('msg-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (await sendMessage(form.elements.text.value)) form.reset();
});
document.getElementById('msg-read').addEventListener('click', () => {
  reader.stop();
  messageDismissed = messageView.message.id;
  messageReadPending = messageDismissed;
  nextMessageAt = 0;
  frame();
});

document.getElementById('goal-close').addEventListener('click', () => { goalWinners = []; frame(); });

// ---- データの更新 ----
// 成功したら30分後、失敗したら1分後から間隔を倍にしながら取り直す
const feeds = [weatherSource, calendarSource].map((source) => ({ source, failures: 0, nextAt: 0, busy: false, again: false }));
async function refreshFeed(feed) {
  if (feed.busy) { feed.again = true; return; }
  feed.busy = true;
  let failed = true;
  try { failed = (await feed.source.refresh()).error; } catch { /* refresh は失敗を値で返すが念のため */ }
  feed.busy = false;
  feed.failures = failed ? feed.failures + 1 : 0;
  feed.nextAt = now() + nextRefreshDelay(feed.failures);
  if (feed.again) { feed.again = false; refreshFeed(feed); }
  frame();
}
function refreshAll() {
  for (const feed of feeds) refreshFeed(feed);
}
function refreshDue() {
  for (const feed of feeds) if (!feed.busy && now() >= feed.nextAt) refreshFeed(feed);
}
window.addEventListener('online', () => { nextPackingSyncAt = 0; nextPointsAt = 0; refreshAll(); });

// ---- 1秒ごとの処理 ----
function phaseTotalMs(phase) {
  const d = toDurations(settings);
  return phase === 'work' ? d.workMs : phase === 'short_break' ? d.shortBreakMs : d.longBreakMs;
}

// 1つの処理が失敗しても、時計とタイマーを止めない
function guarded(step) {
  // 同期処理だけを包む。ここで出る例外に中継URLは含まれない（通信は別経路）
  try { step(); } catch (error) { console.error('[desk]', error); }
}

function remember(keys, nowMs) {
  for (const key of keys) notified.add(key);
  saveNotified(storage, notified);
  notified = loadNotified(storage, nowMs); // 古い記録を落とす
  for (const key of keys) notified.add(key);
}

function frame() {
  const nowMs = now();

  guarded(() => {
    for (const change of timer.tick()) {
      if (change.type === 'break_soon') {
        notifier.notify('break_soon');
        showToast('あと3分で休憩です。区切りのいいところまで進めましょう');
      } else if (!change.stale) notifier.notify(change.from === 'work' ? 'work_end' : 'break_end');
    }
  });

  const calendar = calendarSource.current();
  guarded(() => {
    const due = dueDepartures(calendar.data ?? [], nowMs, { prepareMin: settings.prepareLeadMin, departMin: settings.notifyLeadMin }, notified);
    if (due.length === 0) return;
    remember(due.flatMap((d) => d.keys), nowMs);
    // 出発と準備が重なったときは、先頭の出発を優先する
    const [{ stage, events }] = due;
    notifier.notify(stage);
    const call = stage === 'depart' ? 'もうすぐ出発なのだ' : 'そろそろ準備なのだ';
    showToast(`${call}　${formatEventTime(events[0], nowMs)} ${events.map((e) => e.title).join('、')}`);
  });

  guarded(() => {
    if (!messageVisible()) return;
    const { id, text, atMs } = messageView.message;
    const key = `msg:${id}@${atMs}`;
    if (notified.has(key)) return;
    remember([key], nowMs);
    notifier.notify('message');
    // 音を出せない間は、文章を外部の音声サービスに送らない
    if (notifier.isUnlocked()) reader.read(text);
    else messageVoice = 'locked';
  });

  guarded(() => {
    const due = dueReminders(reminders, nowMs, notified);
    if (due.length === 0) return;
    const day = jstDayStart(nowMs);
    remember(due.map((r) => reminderKey(r, day)), nowMs);
    notifier.notify('event');
    showToast(`🔁 ${due[0].time} ${due.map((r) => r.title).join('、')}`);
  });

  guarded(() => {
    checkGoals(nowMs);
    renderGoalOverlay(document, { winners: goalWinners, settings });
  });

  const snap = timer.snapshot();
  guarded(() => {
    document.body.dataset.phase = snap.status === 'idle' ? 'idle' : snap.phase;
    document.body.classList.toggle('break-soon', snap.warning);
    const night = settings.nightEnabled && isNight(nowMs, settings.nightStart, settings.nightEnd);
    document.body.classList.toggle('night', night);
    dimmer.setAfter(night ? NIGHT_DIM_MS : settings.dimAfterMin * 60000);
    dimmer.hold(snap.status === 'running' || !toast.hidden || messageVisible() || goalVisible());
    dimmer.tick();
  });

  const screen = document.body.dataset.screen;
  guarded(() => { document.querySelector('#tabs [data-tab=points]').hidden = currentPoints().data?.canEdit !== true; });
  guarded(() => {
    document.querySelector('#tabs [data-tab=message]').hidden = messageView?.canSend !== true;
    renderMessage(document, { view: messageView, overlay: messageVisible(), nowMs, status: messageStatus, busy: messageBusy, voice: messageVoice });
  });
  const totalMs = phaseTotalMs(snap.phase);
  if (screen === 'home') {
    guarded(() => renderHome(document, { nowMs, weather: weatherSource.current(), calendar, timer: snap, totalMs, settings, battery, packing }));
    guarded(() => renderHomePoints(document, { points: currentPoints(), settings, outdated: pointsOutdated }));
  } else if (screen === 'week') {
    guarded(() => renderWeek(document, { nowMs, calendar, reminders, settings }));
  } else if (screen === 'packing') {
    guarded(() => renderPacking(document, { nowMs, calendar, packing, settings, adding: packingAdding, notice: packageNotice, selected: packageSelected, open: packingOpen, syncText: packingSyncText }));
  } else if (screen === 'points') {
    guarded(() => renderPoints(document, { points: currentPoints(), settings, outdated: pointsOutdated, busy: pointsBusy, status: pointsStatus }));
  } else if (screen === 'weather') {
    guarded(() => renderWeather(document, { nowMs, weather: weatherSource.current(), settings }));
  } else if (screen === 'timer') {
    guarded(() => renderTimer(document, { timer: snap, cycles: settings.cyclesBeforeLong, totalMs }));
  } else if (screen === 'settings') {
    guarded(() => renderPowerStatus(document, powerStatusText()));
  }
  guarded(() => returnHomeIfIdle(screen, snap));
}

updateSoundHint();
if (!demo) {
  // 最初の描画より先に周期処理を始める（描画が失敗しても時計と再取得が動くように）
  setInterval(() => { frame(); refreshDue(); guarded(powerTick); packingSyncTick(); pointsTick(); messageTick(); }, 1000);
  refreshAll();
  requestWakeLock();
  startBattery();
}
applyScreen();
