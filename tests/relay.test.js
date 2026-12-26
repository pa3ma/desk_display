// relay/Code.gs（Google Apps Script）を、Google のサービスを差し替えて読み込み、検証する
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const SOURCE = readFileSync(new URL('../relay/Code.gs', import.meta.url), 'utf8');
const TOKEN = 'a'.repeat(32);
const NOW = Date.parse('2026-11-12T14:05:00+09:00');
let gas, props, fetches, calendarCalls, fetchReply, events, extraCalendars;

function load() {
  props = new Map([['TOKEN', TOKEN]]);
  fetches = []; calendarCalls = []; events = []; extraCalendars = new Map();
  fetchReply = { code: 200, body: JSON.stringify({ statusCode: 100, body: {}, message: 'success' }) };
  const context = {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (props.has(k) ? props.get(k) : null),
      setProperty: (k, v) => { props.set(k, String(v)); },
      setProperties: (o) => { for (const [k, v] of Object.entries(o)) props.set(k, String(v)); },
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    CalendarApp: {
      getDefaultCalendar: () => ({ getEvents: (start, end) => { calendarCalls.push([start.getTime(), end.getTime()]); return events; } }),
      getCalendarById: (id) => (extraCalendars.has(id) ? { getEvents: (start, end) => { calendarCalls.push([start.getTime(), end.getTime(), id]); return extraCalendars.get(id); } } : null),
    },
    UrlFetchApp: { fetch: (url, options) => {
      fetches.push({ url, options });
      if (fetchReply.throws) throw new Error('network');
      return { getResponseCode: () => fetchReply.code, getContentText: () => fetchReply.body };
    } },
    Utilities: {
      computeHmacSha256Signature: (value, key) => [...crypto.createHmac('sha256', key).update(value).digest()].map((b) => (b > 127 ? b - 256 : b)),
      base64Encode: (bytes) => Buffer.from(bytes.map((b) => (b + 256) % 256)).toString('base64'),
      getUuid: () => 'nonce-1',
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
  };
  vm.createContext(context);
  vm.runInContext(SOURCE, context);
  context.nowMs_ = () => NOW;
  return context;
}
const call = (parameter) => JSON.parse(gas.doGet({ parameter }).text);
const withPlug = () => { props.set('SWITCHBOT_TOKEN', 'sb-token'); props.set('SWITCHBOT_SECRET', 'sb-secret'); props.set('SWITCHBOT_DEVICE_ID', 'AABBCCDDEEFF'); };
beforeEach(() => { gas = load(); });

test('トークンが違う・未設定・短い場合は unauthorized で、何も呼ばない', () => {
  withPlug();
  assert.deepEqual(call({ token: 'wrong', action: 'plug', state: 'on' }), { error: 'unauthorized' });
  assert.deepEqual(call({}), { error: 'unauthorized' });
  props.set('TOKEN', 'short');
  assert.deepEqual(call({ token: 'short' }), { error: 'unauthorized' });
  props.delete('TOKEN');
  assert.deepEqual(call({ token: '' }), { error: 'unauthorized' });
  assert.equal(fetches.length + calendarCalls.length, 0);
});

test('action なしは、今日0時（日本時間）から31日間の予定を返す', () => {
  const mk = (id, title, s, e, allDay) => ({ isRecurringEvent: () => false, getId: () => id, getTitle: () => title, getStartTime: () => new Date(s), getEndTime: () => new Date(e), isAllDayEvent: () => allDay });
  events = [mk('e1', '会議', NOW + 3600e3, NOW + 7200e3, false)];
  const out = call({ token: TOKEN });
  const start = Date.parse('2026-11-12T00:00:00+09:00');
  assert.deepEqual(calendarCalls, [[start, start + 31 * 86400e3]]);
  assert.deepEqual(out, [{ id: 'e1', title: '会議', start: new Date(NOW + 3600e3).toISOString(), end: new Date(NOW + 7200e3).toISOString(), allDay: false }]);
  assert.equal(fetches.length, 0);
});

test('plug on: 登録済みデバイスへ turnOn を署名付きで送り、最終連絡時刻を記録する', () => {
  withPlug();
  assert.deepEqual(call({ token: TOKEN, action: 'plug', state: 'on' }), { ok: true, state: 'on' });
  assert.equal(fetches.length, 1);
  const { url, options } = fetches[0];
  assert.equal(url, 'https://api.switch-bot.com/v1.1/devices/AABBCCDDEEFF/commands');
  assert.equal(options.method, 'post');
  assert.deepEqual(JSON.parse(options.payload), { command: 'turnOn', parameter: 'default', commandType: 'command' });
  const expected = crypto.createHmac('sha256', 'sb-secret').update(`sb-token${NOW}nonce-1`).digest('base64').toUpperCase();
  assert.equal(options.headers.sign, expected);
  assert.equal(options.headers.Authorization, 'sb-token');
  assert.equal(options.headers.t, String(NOW));
  assert.equal(options.headers.nonce, 'nonce-1');
  assert.equal(props.get('LAST_SEEN'), String(NOW));
});

test('plug off は turnOff を送る', () => {
  withPlug();
  assert.deepEqual(call({ token: TOKEN, action: 'plug', state: 'off' }), { ok: true, state: 'off' });
  assert.equal(JSON.parse(fetches[0].options.payload).command, 'turnOff');
});

test('plug: on/off 以外は bad_request、未設定は plug_not_configured で、どちらも送信しない', () => {
  withPlug();
  assert.deepEqual(call({ token: TOKEN, action: 'plug', state: 'toggle' }), { error: 'bad_request' });
  props.delete('SWITCHBOT_SECRET');
  assert.deepEqual(call({ token: TOKEN, action: 'plug', state: 'on' }), { error: 'plug_not_configured' });
  assert.equal(fetches.length, 0);
});

test('plug: SwitchBot がエラーを返す・HTTPエラー・通信失敗・JSONでない応答は plug_failed', () => {
  withPlug();
  fetchReply = { code: 200, body: JSON.stringify({ statusCode: 190, message: 'wrong deviceId' }) };
  assert.deepEqual(call({ token: TOKEN, action: 'plug', state: 'on' }), { error: 'plug_failed' });
  fetchReply = { code: 401, body: '{"message":"Unauthorized"}' };
  assert.deepEqual(call({ token: TOKEN, action: 'plug', state: 'on' }), { error: 'plug_failed' });
  fetchReply = { throws: true };
  assert.deepEqual(call({ token: TOKEN, action: 'plug', state: 'on' }), { error: 'plug_failed' });
  fetchReply = { code: 200, body: '<html>' };
  assert.deepEqual(call({ token: TOKEN, action: 'plug', state: 'on' }), { error: 'plug_failed' });
});

test('plug: URL で別のデバイスや命令を指定しても無視する', () => {
  withPlug();
  call({ token: TOKEN, action: 'plug', state: 'on', deviceId: 'EVIL', device: 'EVIL', command: 'unlock' });
  assert.equal(fetches[0].url, 'https://api.switch-bot.com/v1.1/devices/AABBCCDDEEFF/commands');
  assert.equal(JSON.parse(fetches[0].options.payload).command, 'turnOn');
});

test('heartbeat: ok を返し、最終連絡時刻だけ更新する', () => {
  withPlug();
  assert.deepEqual(call({ token: TOKEN, action: 'heartbeat' }), { ok: true });
  assert.equal(props.get('LAST_SEEN'), String(NOW));
  assert.equal(fetches.length + calendarCalls.length, 0);
});

test('知らない action は bad_request', () => {
  assert.deepEqual(call({ token: TOKEN, action: 'reboot' }), { error: 'bad_request' });
});

test('shouldFailSafe: 30分を超えて連絡がなければ true。記録がなければ true', () => {
  const M30 = 30 * 60000;
  assert.equal(gas.shouldFailSafe(NOW - M30, NOW), false);
  assert.equal(gas.shouldFailSafe(NOW - M30 - 1, NOW), true);
  assert.equal(gas.shouldFailSafe(NaN, NOW), true);
  assert.equal(gas.shouldFailSafe(null, NOW), true);
});

test('failSafe: 連絡が途絶えていたら turnOn を1回送る', () => {
  withPlug();
  props.set('LAST_SEEN', String(NOW - 31 * 60000));
  gas.failSafe({ triggerUid: 'x' });
  assert.equal(fetches.length, 1);
  assert.equal(JSON.parse(fetches[0].options.payload).command, 'turnOn');
  assert.equal(props.get('LAST_SEEN'), String(NOW - 31 * 60000)); // 安全策は「連絡があった」ことにしない
});

test('failSafe: 連絡が続いている・SwitchBot 未設定なら何もしない', () => {
  withPlug();
  props.set('LAST_SEEN', String(NOW - 5 * 60000));
  gas.failSafe();
  assert.equal(fetches.length, 0);
  props.delete('SWITCHBOT_TOKEN'); props.set('LAST_SEEN', String(NOW - 99 * 60000));
  gas.failSafe();
  assert.equal(fetches.length, 0);
});

test('listSwitchBotDevices: 自分のデバイスの名前・ID・種類を返す（編集画面から実行して確認する用）', () => {
  withPlug();
  fetchReply = { code: 200, body: JSON.stringify({ statusCode: 100, body: { deviceList: [
    { deviceId: 'AABBCCDDEEFF', deviceName: '充電用プラグ', deviceType: 'Plug Mini (JP)' },
    { deviceId: '112233445566', deviceName: '温湿度計', deviceType: 'Meter' },
  ] } }) };
  const logged = [];
  gas.console = { log: (...a) => logged.push(a.join(' ')) };
  const list = gas.listSwitchBotDevices();
  assert.deepEqual(JSON.parse(JSON.stringify(list)), [
    { id: 'AABBCCDDEEFF', name: '充電用プラグ', type: 'Plug Mini (JP)' },
    { id: '112233445566', name: '温湿度計', type: 'Meter' },
  ]);
  assert.equal(fetches[0].url, 'https://api.switch-bot.com/v1.1/devices');
  assert.equal(fetches[0].options.method, 'get');
  assert.ok(logged.some((line) => line.includes('AABBCCDDEEFF') && line.includes('充電用プラグ')));
  assert.ok(!logged.some((line) => line.includes('sb-secret') || line.includes('sb-token')));
});

test('listSwitchBotDevices: トークンとシークレットが未設定なら案内を出して空を返す', () => {
  const logged = [];
  gas.console = { log: (...a) => logged.push(a.join(' ')) };
  assert.equal(gas.listSwitchBotDevices().length, 0);
  assert.equal(fetches.length, 0);
  assert.ok(logged.some((line) => line.includes('SWITCHBOT_TOKEN')));
});

test('CALENDAR_IDS があれば、既定に加えてそのカレンダーの予定も開始順に混ぜて返す。見つからないIDは飛ばす', () => {
  const mk = (id, title, s, e) => ({ isRecurringEvent: () => false, getId: () => id, getTitle: () => title, getStartTime: () => new Date(s), getEndTime: () => new Date(e), isAllDayEvent: () => false });
  events = [mk('d1', '既定の予定', NOW + 7200e3, NOW + 9000e3)];
  extraCalendars.set('team@group.calendar.google.com', [mk('t1', '練習試合', NOW + 3600e3, NOW + 5400e3), mk('d1', '既定の予定', NOW + 7200e3, NOW + 9000e3)]);
  props.set('CALENDAR_IDS', ' team@group.calendar.google.com , missing@example.com ,, ');
  const out = call({ token: TOKEN });
  assert.deepEqual(out.map((e) => e.title), ['練習試合', '既定の予定']);
  assert.deepEqual(calendarCalls.map((c) => c[2] ?? 'default'), ['default', 'team@group.calendar.google.com']);
});

const post = (parameter, body) => JSON.parse(gas.doPost({ parameter, postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).text);
const packingDoc = (n) => ({ options: ['水筒'], packages: {}, lists: { e1: { startMs: 1, rows: Array.from({ length: n }, () => ({ item: 'ユニフォーム:はちまき', count: 1, c1: true, c2: false })) } } });

test('持ち物: 保存前は rev 0 と null を返す', () => {
  assert.deepEqual(call({ token: TOKEN, action: 'packing' }), { ok: true, rev: 0, data: null });
});
test('持ち物: 保存して読み戻せる（9KB を超える量は分割して保存）', () => {
  const data = packingDoc(400);
  assert.deepEqual(post({ token: TOKEN, action: 'packing' }, { rev: 0, data }), { ok: true, rev: 1 });
  assert.deepEqual(call({ token: TOKEN, action: 'packing' }), { ok: true, rev: 1, data });
  for (const [k, v] of props) assert.ok(Buffer.byteLength(v) < 9000, k);
});
test('持ち物: rev が古ければ書かずに conflict', () => {
  post({ token: TOKEN, action: 'packing' }, { rev: 0, data: packingDoc(1) });
  assert.deepEqual(post({ token: TOKEN, action: 'packing' }, { rev: 0, data: packingDoc(2) }), { error: 'conflict' });
  assert.equal(call({ token: TOKEN, action: 'packing' }).data.lists.e1.rows.length, 1);
});
test('持ち物: トークン違い・壊れた本文・大きすぎる本文は書かない', () => {
  assert.deepEqual(post({ token: 'wrong', action: 'packing' }, { rev: 0, data: packingDoc(1) }), { error: 'unauthorized' });
  assert.deepEqual(post({ token: TOKEN, action: 'packing' }, '{'), { error: 'bad_request' });
  assert.deepEqual(post({ token: TOKEN, action: 'packing' }, { rev: 0, data: [] }), { error: 'bad_request' });
  assert.deepEqual(post({ token: TOKEN, action: 'packing' }, { rev: 0, data: packingDoc(5000) }), { error: 'too_large' });
  assert.equal(call({ token: TOKEN, action: 'packing' }).rev, 0);
});

const PHONE = 'b'.repeat(32);
test('スマホ用トークン: 予定の読み取りと、持ち物の読み書きはできる', () => {
  props.set('PHONE_TOKEN', PHONE);
  assert.deepEqual(call({ token: PHONE }), []);
  assert.deepEqual(post({ token: PHONE, action: 'packing' }, { rev: 0, data: packingDoc(1) }), { ok: true, rev: 1 });
  assert.equal(call({ token: PHONE, action: 'packing' }).rev, 1);
});
test('スマホ用トークン: プラグの操作と生存連絡はできない', () => {
  withPlug();
  props.set('PHONE_TOKEN', PHONE);
  assert.deepEqual(call({ token: PHONE, action: 'plug', state: 'off' }), { error: 'forbidden' });
  assert.deepEqual(call({ token: PHONE, action: 'heartbeat' }), { error: 'forbidden' });
  assert.equal(fetches.length, 0);
  assert.equal(props.has('LAST_SEEN'), false);
});
test('スマホ用トークン: 短い値と、削除した後は使えない', () => {
  props.set('PHONE_TOKEN', 'short');
  assert.deepEqual(call({ token: 'short' }), { error: 'unauthorized' });
  props.delete('PHONE_TOKEN');
  assert.deepEqual(call({ token: PHONE }), { error: 'unauthorized' });
  assert.deepEqual(post({ token: PHONE, action: 'packing' }, { rev: 0, data: packingDoc(1) }), { error: 'unauthorized' });
});

// ---------- 得点 ----------
const postPoints = (token, body) => post({ token, action: 'points' }, body);
const phone = (body) => { props.set('PHONE_TOKEN', PHONE); return postPoints(PHONE, body); };
const getPoints = (token) => call({ token, action: 'points' });

test('得点: 初期状態は0点とプリセット8項目で、タブレット用は読むだけ、スマホ用は操作できる', () => {
  const owner = getPoints(TOKEN);
  assert.equal(owner.canEdit, false);
  assert.deepEqual(owner.data.scores, [0, 0]);
  assert.deepEqual(owner.data.history, []);
  assert.deepEqual(owner.data.items.map((i) => [i.title, i.points]), [
    ['言われてすぐ行動できた', 1], ['言われてすぐ行動できなかった', -1],
    ['自分で考えて行動できた', 1], ['自分で考えて行動できなかった', -1],
    ['タイマーで行動できた', 1], ['タイマーで行動できなかった', -1],
    ['まみぞうにほめられた', 3], ['まみぞうに怒られた', -3],
  ]);
  props.set('PHONE_TOKEN', PHONE);
  assert.equal(getPoints(PHONE).canEdit, true);
});

test('得点: タブレット用トークンと不正なトークンでは操作できない', () => {
  assert.deepEqual(postPoints(TOKEN, { op: 'award', who: 0, itemId: 'd1' }), { error: 'forbidden' });
  assert.deepEqual(postPoints('wrong', { op: 'award', who: 0, itemId: 'd1' }), { error: 'unauthorized' });
  assert.deepEqual(getPoints(TOKEN).data.scores, [0, 0]);
});

test('得点: 付けると合計が変わり、直近5件だけを新しい順に残す', () => {
  for (let i = 0; i < 6; i++) phone({ op: 'award', who: 0, itemId: 'd1' });
  const out = phone({ op: 'award', who: 1, itemId: 'd2' });
  assert.deepEqual(out.data.scores, [6, -1]);
  assert.equal(out.data.history.length, 5);
  assert.deepEqual(out.data.history[0], { id: 'h7', who: 1, title: '言われてすぐ行動できなかった', points: -1, atMs: NOW });
  assert.equal(out.data.history[4].id, 'h3');
  assert.deepEqual(getPoints(TOKEN).data, out.data);
});

test('得点: 取り消すと点が戻り、記録が消える', () => {
  phone({ op: 'award', who: 1, itemId: 'd1' });
  const out = phone({ op: 'undo', entryId: 'h1' });
  assert.deepEqual(out.data.scores, [0, 0]);
  assert.deepEqual(out.data.history, []);
  assert.deepEqual(phone({ op: 'undo', entryId: 'h1' }), { error: 'not_found' });
});

test('得点: 項目の追加・変更・削除。過去の記録は変わらない', () => {
  let out = phone({ op: 'item_add', title: ' 宿題を自分で始めた ', points: 3 });
  const id = out.data.items.at(-1).id;
  assert.equal(out.data.items.at(-1).title, '宿題を自分で始めた');
  phone({ op: 'award', who: 0, itemId: id });
  out = phone({ op: 'item_update', id, title: '宿題', points: -2 });
  assert.deepEqual(out.data.items.at(-1), { id, title: '宿題', points: -2 });
  out = phone({ op: 'item_delete', id });
  assert.equal(out.data.items.some((i) => i.id === id), false);
  assert.equal(out.data.history[0].title, '宿題を自分で始めた');
  assert.deepEqual(out.data.scores, [3, 0]);
});

test('得点: 不正な入力と件数の上限', () => {
  for (const body of [{ op: 'award', who: 2, itemId: 'd1' }, { op: 'item_add', title: '', points: 1 }, { op: 'item_add', title: 'x'.repeat(21), points: 1 },
    { op: 'item_add', title: 'x', points: 0 }, { op: 'item_add', title: 'x', points: 100 }, { op: 'item_add', title: 'x', points: 1.5 }, { op: 'what' }]) {
    assert.deepEqual(phone(body), { error: 'bad_request' }, JSON.stringify(body));
  }
  assert.deepEqual(phone({ op: 'award', who: 0, itemId: 'nope' }), { error: 'not_found' });
  for (let i = 0; i < 4; i++) assert.equal(phone({ op: 'item_add', title: `項目${i}`, points: 1 }).ok, true);
  assert.deepEqual(phone({ op: 'item_add', title: '多すぎ', points: 1 }), { error: 'too_many' });
});

test('得点: 使うとその人だけ0になり、記録に残る。取り消すと戻る', () => {
  phone({ op: 'award', who: 0, itemId: 'd7' });
  phone({ op: 'award', who: 1, itemId: 'd1' });
  let out = phone({ op: 'use', who: 0, score: 3 });
  assert.deepEqual(out.data.scores, [0, 1]);
  assert.deepEqual(out.data.history[0], { id: 'h3', who: 0, title: '得点を使った', points: -3, atMs: NOW });
  phone({ op: 'award', who: 0, itemId: 'd1' });
  out = phone({ op: 'undo', entryId: 'h3' });
  assert.deepEqual(out.data.scores, [4, 1]);
});

test('得点: マイナスの得点も0に戻せる', () => {
  phone({ op: 'award', who: 1, itemId: 'd8' });
  const out = phone({ op: 'use', who: 1, score: -3 });
  assert.deepEqual(out.data.scores, [0, 0]);
  assert.equal(out.data.history[0].title, '得点を0に戻した');
  assert.equal(out.data.history[0].points, 3);
});

test('得点: 確認した得点と違うとき・0点・権限がないときは使えない', () => {
  phone({ op: 'award', who: 0, itemId: 'd7' });
  assert.deepEqual(phone({ op: 'use', who: 0, score: 2 }), { error: 'conflict' });
  assert.deepEqual(phone({ op: 'use', who: 1, score: 0 }), { error: 'bad_request' });
  assert.deepEqual(phone({ op: 'use', who: 2, score: 3 }), { error: 'bad_request' });
  assert.deepEqual(postPoints(TOKEN, { op: 'use', who: 0, score: 3 }), { error: 'forbidden' });
  assert.deepEqual(getPoints(TOKEN).data.scores, [3, 0]);
});

const GOALS = [['シール', 5], ['文房具', 10], ['映画', 20], ['プール', 35], ['遊園地', 50]].map(([title, points]) => ({ title, points }));
const withGoal = (i, change) => GOALS.map((g, at) => (at === i ? { ...g, ...change } : g));
const setGoals = (goals) => phone({ op: 'goals_set', goals });

test('目標: 最初は未設定で、スマホから5段階まで決められる。点数の順に並ぶ', () => {
  assert.deepEqual(getPoints(TOKEN).data.goals, []);
  assert.deepEqual(setGoals(GOALS).data.goals, GOALS);
  const out = setGoals(withGoal(0, { title: ' 旅行 ', points: 60 }));
  assert.deepEqual(out.data.goals, [...GOALS.slice(1), { title: '旅行', points: 60 }]);
  assert.deepEqual(getPoints(TOKEN).data.goals, out.data.goals);
  assert.deepEqual(setGoals(GOALS.slice(3)).data.goals, GOALS.slice(3));
  assert.deepEqual(setGoals([]).data.goals, []);
});

test('目標: 不正な入力と、タブレット用トークンでの操作は拒む', () => {
  setGoals(GOALS);
  for (const goals of [undefined, 'x', [...GOALS, { title: 'x', points: 60 }], withGoal(1, { title: ' ' }), withGoal(1, { title: 'x'.repeat(21) }),
    withGoal(1, { points: 0 }), withGoal(1, { points: 1000 }), withGoal(1, { points: 1.5 }), withGoal(1, { points: null }), withGoal(1, { points: 5 }), [null]]) {
    assert.deepEqual(setGoals(goals), { error: 'bad_request' }, JSON.stringify(goals));
  }
  assert.deepEqual(postPoints(TOKEN, { op: 'goals_set', goals: [] }), { error: 'forbidden' });
  assert.deepEqual(postPoints(TOKEN, { op: 'goal_claim', who: 0, score: 5, ...GOALS[0] }), { error: 'forbidden' });
  assert.deepEqual(getPoints(TOKEN).data.goals, GOALS);
});

test('目標: 届いた段階ならどれでも交換でき、その点数だけ引いて余りを残す。取り消すと戻る', () => {
  setGoals(GOALS);
  for (let i = 0; i < 6; i++) phone({ op: 'award', who: 0, itemId: 'd7' }); // 18点
  let out = phone({ op: 'goal_claim', who: 0, score: 18, ...GOALS[0] });
  assert.deepEqual(out.data.scores, [13, 0]);
  out = phone({ op: 'goal_claim', who: 0, score: 13, ...GOALS[1] });
  assert.deepEqual(out.data.scores, [3, 0]);
  assert.deepEqual(out.data.goals, GOALS);
  assert.equal(out.data.history[0].title, '文房具と交換');
  assert.equal(out.data.history[0].points, -10);
  out = phone({ op: 'undo', entryId: out.data.history[0].id });
  assert.deepEqual(out.data.scores, [13, 0]);
});

test('目標: 届いていない・確認した内容と違う・二重の交換は引かない', () => {
  setGoals(GOALS);
  for (let i = 0; i < 2; i++) phone({ op: 'award', who: 0, itemId: 'd7' }); // 6点
  assert.deepEqual(phone({ op: 'goal_claim', who: 0, score: 6, ...GOALS[1] }), { error: 'bad_request' });
  assert.deepEqual(phone({ op: 'goal_claim', who: 0, score: 5, ...GOALS[0] }), { error: 'conflict' });
  assert.deepEqual(phone({ op: 'goal_claim', who: 0, score: 6, title: '映画', points: 5 }), { error: 'conflict' });
  assert.deepEqual(phone({ op: 'goal_claim', who: 0, score: 6, title: GOALS[0].title, points: 4 }), { error: 'conflict' });
  assert.deepEqual(phone({ op: 'goal_claim', who: 2, score: 6, ...GOALS[0] }), { error: 'bad_request' });
  assert.equal(phone({ op: 'goal_claim', who: 0, score: 6, ...GOALS[0] }).ok, true);
  assert.deepEqual(phone({ op: 'goal_claim', who: 0, score: 6, ...GOALS[0] }), { error: 'conflict' });
  assert.deepEqual(getPoints(TOKEN).data.scores, [1, 0]);
});

test('目標: 目標がなかった頃の保存データも、得点と記録を残したまま使える', () => {
  const old = { items: [{ id: 'd1', title: 'あ', points: 1 }], scores: [7, -1], history: [{ id: 'h1', who: 0, title: 'あ', points: 1, atMs: 1 }], seq: 1 };
  props.set('POINTS', JSON.stringify(old));
  assert.deepEqual(getPoints(TOKEN).data, { ...old, goals: [] });
  assert.deepEqual(setGoals(GOALS).data, { ...old, goals: GOALS });
});

const postMessage = (token, body) => JSON.parse(gas.doPost({ parameter: { token, action: 'message' }, postData: { contents: JSON.stringify(body) } }).text);

test('伝言: スマホが送り、タブレットが読んだことを記録できる', () => {
  props.set('PHONE_TOKEN', PHONE);
  assert.deepEqual(call({ token: TOKEN, action: 'message' }), { ok: true, canSend: false, message: null });
  const sent = postMessage(PHONE, { op: 'send', text: ' 帰るよ ' });
  assert.equal(sent.message.text, '帰るよ');
  assert.equal(sent.message.readAtMs, null);
  assert.equal(call({ token: PHONE, action: 'message' }).canSend, true);
  const read = postMessage(TOKEN, { op: 'read', id: sent.message.id });
  assert.equal(read.message.readAtMs, NOW);
});

test('伝言: タブレット用のトークンは送れない。長すぎる・空・別のIDは拒む', () => {
  props.set('PHONE_TOKEN', PHONE);
  assert.deepEqual(postMessage(TOKEN, { op: 'send', text: 'a' }), { error: 'forbidden' });
  assert.deepEqual(postMessage(PHONE, { op: 'send', text: '  ' }), { error: 'bad_request' });
  assert.deepEqual(postMessage(PHONE, { op: 'send', text: 'あ'.repeat(61) }), { error: 'bad_request' });
  postMessage(PHONE, { op: 'send', text: 'a' });
  assert.deepEqual(postMessage(TOKEN, { op: 'read', id: 'old' }), { error: 'not_found' });
  assert.deepEqual(postMessage('wrong', { op: 'read', id: 'old' }), { error: 'unauthorized' });
});

test('繰り返し予定は、同じIDでも各回を返す。単発のIDは変えない', () => {
  props.set('CALENDAR_IDS', 'sub');
  const mk = (id, day, recurring) => ({ getId: () => id, getTitle: () => '練習', isAllDayEvent: () => false, isRecurringEvent: () => recurring,
    getStartTime: () => new Date(NOW + day * 86400e3), getEndTime: () => new Date(NOW + day * 86400e3 + 3600e3) });
  events = [mk('r', 1, true), mk('r', 8, true), mk('s', 2, false)];
  extraCalendars.set('sub', [mk('r', 1, true), mk('s', 2, false)]); // 別のカレンダーにある同じ予定は1件にまとめる
  const ids = call({ token: TOKEN }).map((e) => e.id);
  assert.deepEqual(ids, [`r_${NOW + 86400e3}`, 's', `r_${NOW + 8 * 86400e3}`]);
});
