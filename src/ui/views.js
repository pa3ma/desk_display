// 画面の描画。値が変わった所だけ DOM を触る（1秒ごとに呼ばれるため）。
// 予定の題名など外から来た文字列は textContent でだけ入れる。
import {
  formatClock, formatDate, formatRemaining, formatEventTime, formatUpdated, formatHour, phaseLabel,
  formatWeekHead, formatRain, formatStamp,
} from './format.js';
import { weatherLabel, nextHours, rainNotice } from '../services/weather.js';
import { goalProgress } from '../core/goal.js';
import { barSegments, isBarLow } from '../core/bar.js';
import { weekDays, eventsByDay, jstDayStart, WINDOW_DAYS, monthLabelOf } from '../core/week.js';
import { remindersOn } from '../core/reminders.js';
import { tomorrowCard, nextEvents } from '../core/tomorrow.js';
import { personNames } from '../core/settings.js';
import { rowsFor, COUNT_MAX, PACKAGE_NAMES, groupOptions, summarizeRows } from '../core/packing.js';

const signed = (n) => (n > 0 ? `+${n}` : String(n).replace('-', '−'));

// もちものの選択肢の末尾にある「追加」。名前にはなり得ない値にしておく
export const ADD_CHOICE = '\u0001';

const BAR_COUNT = 20;
const GOAL_ROWS = 5;
const PACKING_MAX_EVENTS = 100;
const WEEKDAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];

const byId = (root, id) => root.getElementById(id);

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function setHidden(el, hidden) {
  if (el.hidden !== hidden) el.hidden = hidden;
}

function setAttr(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

// key が変わったときだけ子要素を作り直す
function setChildren(el, key, build) {
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.replaceChildren(...build());
}

function make(root, tag, className, text) {
  const el = root.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function statusLine(result) {
  return formatUpdated(result.updatedAt) + (result.error ? '（更新できません）' : '');
}

function weatherMessage(settings, weather) {
  if (settings.latitude === null) return '設定で場所を入力してください';
  if (!weather.data) return weather.error ? '天気を取得できません。Wi-Fiを確認してください' : '天気を取得しています';
  return '';
}

function calendarMessage(settings, calendar) {
  if (!settings.relayUrl) return '設定でカレンダーを接続してください';
  if (!calendar.data) return calendar.error ? '予定を取得できません。Wi-Fiと中継URLを確認してください' : '予定を取得しています';
  return '';
}

// ---------- バー ----------
export function renderBar(el, { remainingMs, totalMs, status }) {
  if (el.children.length !== BAR_COUNT) {
    el.replaceChildren(...Array.from({ length: BAR_COUNT }, () => make(el.ownerDocument, 'i')));
  }
  const segments = barSegments(remainingMs, totalMs, BAR_COUNT);
  segments.forEach((value, i) => {
    const opacity = value >= 1 ? '1' : value <= 0 ? '0' : value.toFixed(3);
    if (el.children[i].style.opacity !== opacity) el.children[i].style.opacity = opacity;
  });
  setAttr(el, 'data-low', String(isBarLow(remainingMs, totalMs)));
  setAttr(el, 'data-paused', String(status === 'paused'));
}

// ---------- 明日のカード（ホーム） ----------
const TOMORROW_MAX_ITEMS = 8;

function tomorrowTime(event, dayEndMs) {
  if (event.allDay || (event.started && event.endMs >= dayEndMs)) return '終日';
  return event.started ? `〜${formatClock(event.endMs)}` : formatClock(event.startMs);
}

// 予定の下に出す持ち物の行: [だれの分か（2人ともなら空）, 持ち物の名前]
function missingLines({ missing }, people) {
  const join = (names) => names.slice(0, TOMORROW_MAX_ITEMS).join('、')
    + (names.length > TOMORROW_MAX_ITEMS ? ` ほか${names.length - TOMORROW_MAX_ITEMS}点` : '');
  return [['2人とも', missing.both], [people[0], missing.c1], [people[1], missing.c2]]
    .filter(([, names]) => names.length > 0)
    .map(([who, names]) => [who, join(names)]);
}

function renderTomorrow(root, card, nowMs, people) {
  const box = byId(root, 'home-tomorrow');
  setHidden(box, card === null);
  setAttr(root.body, 'data-tomorrow', String(card !== null));
  if (card === null) return;
  const dayStartMs = weekDays(nowMs, 2)[1].startMs;
  const dayEndMs = weekDays(nowMs, 3)[2].startMs;
  const model = {
    date: formatDate(dayStartMs),
    events: card.events.map((e) => ({
      time: tomorrowTime(e, dayEndMs), title: e.title, lines: missingLines(e, people),
      note: e.started || e.left > 0 ? '' : e.total > 0 ? '✓ 持ち物はそろっています' : '持ち物は入っていません',
    })),
    more: card.more,
  };
  setChildren(box, JSON.stringify(model), () => {
    const out = [make(root, 'p', 'tm-head', `明日　${model.date}`)];
    if (model.events.length === 0) out.push(make(root, 'p', 'tm-note', '明日の予定はありません'));
    for (const event of model.events) {
      const item = make(root, 'div', 'tm-event');
      const line = make(root, 'p', 'tm-line');
      line.append(make(root, 'span', 'e-time', event.time), make(root, 'span', 'e-title', event.title));
      item.append(line);
      for (const [who, names] of event.lines) {
        const missing = make(root, 'p', 'tm-missing');
        missing.append(make(root, 'span', 'tm-who', `まだ（${who}）`), names);
        item.append(missing);
      }
      if (event.note !== '') item.append(make(root, 'p', 'tm-note', event.note));
      out.push(item);
    }
    if (model.more > 0) out.push(make(root, 'p', 'tm-note', `ほか${model.more}件の予定`));
    return out;
  });
}

// ---------- ホーム ----------
export function renderHome(root, state) {
  const { nowMs, timer, totalMs, weather, calendar, settings, battery, packing } = state;
  setText(byId(root, 'home-date'), formatDate(nowMs));
  setText(byId(root, 'home-clock'), formatClock(nowMs));

  // 今の天気と雨の予告
  const message = weatherMessage(settings, weather);
  setText(byId(root, 'hw-message'), message);
  setHidden(byId(root, 'hw-body'), message !== '');
  const rain = byId(root, 'home-rain');
  if (message === '') {
    const now = weatherLabel(weather.data.current.code);
    setText(byId(root, 'hw-icon'), now.icon);
    setText(byId(root, 'hw-temp'), `${Math.round(weather.data.current.tempC)}°`);
    setText(byId(root, 'hw-text'), now.text);
    const notice = rainNotice(weather.data, nowMs);
    setHidden(rain, notice === null);
    if (notice) setText(rain, `☔ ${formatRain(notice)}`);
  } else {
    setHidden(rain, true);
  }

  // 電池
  const batteryEl = byId(root, 'home-battery');
  setHidden(batteryEl, !battery);
  if (battery) setText(batteryEl, `${battery.charging ? '⚡' : '🔋'} ${battery.level}%`);

  // バー
  const label = phaseLabel(timer.phase);
  setText(byId(root, 'bar-phase'),
    timer.status === 'running' ? label : timer.status === 'paused' ? `${label}（一時停止中）` : `${label}を始める`);
  setText(byId(root, 'bar-time'), formatRemaining(timer.remainingMs));
  renderBar(byId(root, 'home-bar'), { remainingMs: timer.remainingMs, totalMs, status: timer.status });

  // 次の予定
  const list = byId(root, 'c-events');
  const calMessage = calendarMessage(settings, calendar);
  if (calMessage !== '') {
    setChildren(list, 'none', () => []);
    setText(byId(root, 'c-status'), '');
    setText(byId(root, 'c-message'), calMessage);
    renderTomorrow(root, null, nowMs, []);
    return;
  }
  const card = tomorrowCard({ events: calendar.data, packing, nowMs, start: settings.tomorrowStart });
  renderTomorrow(root, card, nowMs, personNames(settings));
  const { events, cardFirst } = nextEvents(calendar.data, card, nowMs);
  setAttr(list.parentElement, 'data-card-first', String(cardFirst));
  const rows = events.map((e) => [formatEventTime(e, nowMs), e.title]);
  setChildren(list, JSON.stringify(rows), () => rows.map(([time, title]) => {
    const li = make(root, 'li');
    li.append(make(root, 'span', 'e-time', time), make(root, 'span', 'e-title', title));
    return li;
  }));
  setText(byId(root, 'c-message'), events.length > 0 || (card && card.events.length > 0) ? '' : 'このあとの予定はありません');
  setText(byId(root, 'c-status'), statusLine(calendar));
}

// ---------- 週間 ----------
// 1日分の行: [種類, 時刻の表示, 題名]
function dayRows(bucket, reminders, day) {
  const rows = bucket.allDay.map((e) => ({ kind: 'allday', sort: -1, time: '', title: e.title }));
  for (const e of bucket.timed) {
    const continued = e.startMs < day.startMs;
    rows.push({
      kind: 'timed', sort: continued ? 0 : e.startMs - day.startMs,
      time: continued ? `〜${formatClock(e.endMs)}` : formatClock(e.startMs), title: e.title,
    });
  }
  for (const r of remindersOn(reminders, day.startMs)) {
    const [h, m] = r.time.split(':').map(Number);
    rows.push({ kind: 'reminder', sort: (h * 60 + m) * 60000 + 1, time: `🔁 ${r.time}`, title: r.title });
  }
  return rows.sort((a, b) => a.sort - b.sort);
}

export function renderWeek(root, { nowMs, calendar, reminders, settings }) {
  const message = calendarMessage(settings, calendar);
  setText(byId(root, 'week-message'), message);
  setText(byId(root, 'week-status'), calendar.data ? statusLine(calendar) : '');

  // 1か月分を日ごとに縦に並べる（画面は縦にスクロールする）
  const days = weekDays(nowMs, WINDOW_DAYS);
  const buckets = eventsByDay(calendar.data ?? [], days);
  const today = jstDayStart(nowMs);
  const model = days.map((day, i) => ({
    head: formatWeekHead(day.startMs),
    month: monthLabelOf(day.startMs, i === 0),
    label: `${WEEKDAY_NAMES[new Date(day.startMs + 9 * 3600e3).getUTCDay()]}曜日`,
    today: day.startMs === today,
    rows: dayRows(buckets[i], reminders, day),
  }));

  setChildren(byId(root, 'week-days'), JSON.stringify(model), () => model.map((day) => {
    const li = make(root, 'li');
    li.dataset.today = String(day.today);
    li.setAttribute('aria-label', day.label);
    const items = make(root, 'ul', 'wd-items');
    for (const row of day.rows) {
      const item = make(root, 'li', `wd-${row.kind}`);
      if (row.time) item.append(make(root, 'span', 'wd-time', row.time));
      item.append(row.title);
      items.append(item);
    }
    if (day.month !== '') li.append(make(root, 'p', 'wd-month', day.month));
    li.append(make(root, 'p', 'wd-head', day.head), items);
    return li;
  }));
}

// ---------- 持ち物 ----------
// 予定ごとの表: もちもの（選択肢から選ぶ）、2人それぞれのチェック
function packingModel(packing, nowMs, calendar, settings) {
  const message = calendarMessage(settings, calendar);
  const names = personNames(settings);
  if (message !== '') return { message, events: [], options: packing.options, names };
  // 1か月分を日付順に（終日の予定も日付どおりの位置に）
  const events = calendar.data
    .filter((e) => e.endMs > nowMs)
    .sort((a, b) => a.startMs - b.startMs)
    .slice(0, PACKING_MAX_EVENTS)
    .map((e) => ({ id: e.id, time: formatEventTime(e, nowMs), title: e.title, rows: rowsFor(packing, e.id) }));
  return { message: events.length === 0 ? 'このあとの予定はありません' : '', events, options: packing.options, names };
}

function packingRow(root, event, row, index, options, adding, people) {
  const tr = make(root, 'tr');
  const addingHere = adding && adding.eventId === event.id && adding.index === index ? adding : null;

  const itemCell = make(root, 'td');
  const select = make(root, 'select');
  select.dataset.event = event.id;
  select.dataset.index = String(index);
  select.dataset.field = 'item';
  select.setAttribute('aria-label', 'もちもの');
  // 選択肢から消えた名前でも、行の中身は見えるように残す
  const names = row.item === '' || options.includes(row.item) ? options : [...options, row.item];
  const blank = make(root, 'option', '', '選んでください');
  blank.value = '';
  select.append(blank);
  // 中分類（「着替え:」など）ごとにまとめて並べる
  for (const { group, items } of groupOptions(names)) {
    const optgroup = make(root, 'optgroup');
    optgroup.label = group;
    for (const name of items) {
      const option = make(root, 'option', '', name.includes(':') ? name.slice(name.indexOf(':') + 1) : name);
      option.value = name;
      optgroup.append(option);
    }
    select.append(optgroup);
  }
  const add = make(root, 'option', '', '＋ 新しい持ち物を追加…');
  add.value = ADD_CHOICE;
  select.append(add);
  select.value = addingHere ? ADD_CHOICE : row.item;
  const remove = make(root, 'button', 'pack-remove', '×');
  remove.type = 'button';
  remove.dataset.action = 'remove-row';
  remove.dataset.event = event.id;
  remove.dataset.index = String(index);
  remove.setAttribute('aria-label', '行を削除');
  itemCell.append(select, remove);
  if (addingHere) itemCell.append(packingAddForm(root, event.id, index, addingHere));

  const countCell = make(root, 'td', 'pack-count-cell');
  const count = make(root, 'input');
  count.type = 'number';
  count.min = '0';
  count.max = String(COUNT_MAX);
  count.step = '1';
  count.inputMode = 'numeric';
  count.value = String(row.count);
  count.dataset.event = event.id;
  count.dataset.index = String(index);
  count.dataset.field = 'count';
  count.setAttribute('aria-label', '個数');
  countCell.append(count);

  tr.append(itemCell, countCell, packingCheck(root, event.id, index, 'c1', people[0], row.c1));
  tr.append(packingCheck(root, event.id, index, 'c2', people[1], row.c2));
  return tr;
}

// 行の中の追加欄。Enter か「追加」で選択肢に足し、その行に入れる
function packingAddForm(root, eventId, index, adding) {
  const form = make(root, 'form', 'pack-new');
  form.noValidate = true;
  form.dataset.event = eventId;
  form.dataset.index = String(index);
  const input = make(root, 'input');
  input.name = 'name';
  input.maxLength = 20;
  input.autocomplete = 'off';
  input.placeholder = '持ち物の名前';
  input.value = adding.value ?? '';
  input.setAttribute('aria-label', '新しい持ち物の名前');
  const submit = make(root, 'button', 'pack-new-submit', '追加');
  submit.type = 'submit';
  const cancel = make(root, 'button', 'pack-new-cancel', '取消');
  cancel.type = 'button';
  cancel.dataset.action = 'cancel-add';
  form.append(input, submit, cancel);
  if (adding.error) form.append(make(root, 'p', 'error', adding.error));
  return form;
}

function packingCheck(root, eventId, index, who, label, checked) {
  const td = make(root, 'td', 'pack-check-cell');
  const input = make(root, 'input');
  input.type = 'checkbox';
  input.checked = checked;
  input.dataset.event = eventId;
  input.dataset.index = String(index);
  input.dataset.field = who;
  input.setAttribute('aria-label', `${label}が持つ`);
  td.append(input);
  return td;
}

// 予定ごとのパッケージ操作: 大分類を選んで、表に適用する／いまの表を保存する
function packingPackageBar(root, event, packages, notice) {
  const bar = make(root, 'div', 'pack-package');
  const select = make(root, 'select');
  select.dataset.packageFor = event.id;
  select.setAttribute('aria-label', 'パッケージの大分類');
  for (const name of PACKAGE_NAMES) {
    const option = make(root, 'option', '', `${name}（${packages[name].length}件）`);
    option.value = name;
    select.append(option);
  }
  const apply = make(root, 'button', '', 'パッケージを適用');
  apply.type = 'button';
  apply.dataset.action = 'apply-package';
  apply.dataset.event = event.id;
  const save = make(root, 'button', '', '今の表を保存');
  save.type = 'button';
  save.dataset.action = 'save-package';
  save.dataset.event = event.id;
  bar.append(select, apply, save);
  if (notice) bar.append(make(root, 'p', notice.error ? 'error' : 'pack-notice', notice.text));
  return bar;
}

// 見出しは開閉ボタン。閉じているときは要約（件数と、2人それぞれのチェック済み数）だけを出す
function packingEvent(root, event, options, adding, packages, notice, isOpen, names) {
  const section = make(root, 'section', 'pack-event');
  const head = make(root, 'h2', 'pack-head');
  const toggle = make(root, 'button', 'pack-toggle');
  toggle.type = 'button';
  toggle.dataset.action = 'toggle-event';
  toggle.dataset.event = event.id;
  toggle.setAttribute('aria-expanded', String(isOpen));
  const sum = summarizeRows(event.rows);
  const summary = sum.total === 0 ? '未設定' : `${sum.total}件　${names[0]} ${sum.c1}/${sum.total}　${names[1]} ${sum.c2}/${sum.total}`;
  const line = make(root, 'span', 'pack-line');
  line.append(make(root, 'span', 'e-time', event.time), make(root, 'span', 'e-title', event.title));
  toggle.append(line, make(root, 'span', 'pack-sum', summary), make(root, 'span', 'pack-caret', isOpen ? '▾' : '▸'));
  head.append(toggle);
  if (!isOpen) {
    section.append(head);
    return section;
  }

  const table = make(root, 'table', 'pack-table');
  const thead = make(root, 'thead');
  const headRow = make(root, 'tr');
  for (const label of ['もちもの', '個数', ...names]) headRow.append(make(root, 'th', '', label));
  thead.append(headRow);
  const tbody = make(root, 'tbody');
  if (event.rows.length === 0) {
    const tr = make(root, 'tr');
    const td = make(root, 'td', 'pack-empty', '「行を追加」で持ち物を入れます');
    td.colSpan = 4;
    tr.append(td);
    tbody.append(tr);
  }
  table.append(thead, tbody);
  event.rows.forEach((row, i) => tbody.append(packingRow(root, event, row, i, options, adding, names)));

  const add = make(root, 'button', 'pack-add', '行を追加');
  add.type = 'button';
  add.dataset.action = 'add-row';
  add.dataset.event = event.id;
  section.append(head, packingPackageBar(root, event, packages, notice?.eventId === event.id ? notice : null), table, add);
  return section;
}

// adding: 行の中で新しい持ち物を書いている途中の行 { eventId, index, value?, error? }、または null
// notice: パッケージ操作の結果 { eventId, text, error? }、または null
export function renderPacking(root, { nowMs, calendar, packing, settings, adding = null, notice = null, selected = {}, open = new Set(), syncText = '' }) {
  setText(byId(root, 'pack-sync'), syncText);
  const model = packingModel(packing, nowMs, calendar, settings);
  setText(byId(root, 'pack-message'), model.message);
  const list = byId(root, 'pack-events');
  setChildren(list, JSON.stringify({ model, adding, notice, packages: packing.packages, open: [...open] }), () =>
    model.events.map((event) => {
      const section = packingEvent(root, event, model.options, adding, packing.packages, notice, open.has(event.id), model.names);
      const chosen = section.querySelector('[data-package-for]');
      if (chosen && PACKAGE_NAMES.includes(selected[event.id])) chosen.value = selected[event.id];
      return section;
    }));

  setChildren(byId(root, 'pack-packages'), JSON.stringify(packing.packages), () =>
    PACKAGE_NAMES.map((name) => {
      const li = make(root, 'li');
      li.append(make(root, 'strong', '', name));
      const items = packing.packages[name];
      if (items.length === 0) {
        li.append(make(root, 'span', 'pack-empty', 'まだ空です。予定の表を整えて「今の表を保存」で作ります'));
        return li;
      }
      const counts = new Map(items.map((e) => [e.item, e.count]));
      for (const { group, items: names } of groupOptions(items.map((e) => e.item))) {
        const text = names.map((n) => `${n.includes(':') ? n.slice(n.indexOf(':') + 1) : n}×${counts.get(n)}`).join('、');
        li.append(make(root, 'span', 'pack-group', `${group}: ${text}`));
      }
      return li;
    }));

  const chips = byId(root, 'pack-options');
  setChildren(chips, JSON.stringify(packing.options), () => {
    if (packing.options.length === 0) return [make(root, 'li', 'pack-empty', 'まだ選択肢がありません')];
    return packing.options.map((name) => {
      const li = make(root, 'li');
      li.append(make(root, 'span', 'pack-name', name));
      const remove = make(root, 'button', '', '削除');
      remove.type = 'button';
      remove.dataset.action = 'remove-option';
      remove.dataset.option = name;
      remove.setAttribute('aria-label', `${name}を選択肢から削除`);
      li.append(remove);
      return li;
    });
  });
}

export function renderPackingError(root, text) {
  setText(root.querySelector('[data-pack-error="name"]'), text);
}

// ---------- 24時間の天気 ----------
export function renderWeather(root, { nowMs, weather, settings }) {
  const message = weatherMessage(settings, weather);
  setText(byId(root, 'w-message'), message);
  setHidden(byId(root, 'w-body'), message !== '');
  setText(byId(root, 'w-status'), message === '' ? statusLine(weather) : '');
  if (message !== '') return;

  const now = weatherLabel(weather.data.current.code);
  setText(byId(root, 'w-icon'), now.icon);
  setText(byId(root, 'w-temp'), `${Math.round(weather.data.current.tempC)}°`);
  setText(byId(root, 'w-text'), now.text);

  const hours = nextHours(weather.data, nowMs, 24);
  setChildren(byId(root, 'w-hours'), `${weather.updatedAt}:${hours.map((h) => h.timeMs).join()}`, () =>
    hours.map((h) => {
      const li = make(root, 'li');
      if (jstDayStart(h.timeMs) === h.timeMs) li.append(make(root, 'span', 'h-day', '明日'));
      li.append(
        make(root, 'span', 'h-time', formatHour(h.timeMs)),
        make(root, 'span', 'h-icon', weatherLabel(h.code).icon),
        make(root, 'span', 'h-temp', `${Math.round(h.tempC)}°`),
        make(root, 'span', 'h-pop', h.pop === null ? '' : `${Math.round(h.pop)}%`),
      );
      const bar = make(root, 'span', 'h-popbar');
      bar.style.height = `${h.pop === null ? 0 : Math.max(0, Math.min(100, h.pop)) * 0.35}%`;
      li.append(bar);
      return li;
    }));
}

// ---------- タイマー ----------
export function renderTimer(root, { timer, cycles, totalMs }) {
  const label = phaseLabel(timer.phase);
  setText(byId(root, 't-phase'), timer.status === 'paused' ? `${label}（一時停止中）` : label);
  setText(byId(root, 't-remaining'), formatRemaining(timer.remainingMs));
  setText(byId(root, 't-toggle'), timer.status === 'running' ? '一時停止' : timer.status === 'paused' ? '再開' : '開始');
  renderBar(byId(root, 'timer-bar'), { remainingMs: timer.remainingMs, totalMs, status: timer.status });

  const rounds = byId(root, 't-rounds');
  rounds.setAttribute('aria-label', `作業 ${cycles} 回のうち ${Math.min(timer.completedWork, cycles)} 回完了`);
  setChildren(rounds, `${cycles}:${timer.completedWork}`, () =>
    Array.from({ length: cycles }, (_, i) => {
      const li = make(root, 'li');
      if (i < timer.completedWork) li.className = 'done';
      return li;
    }));
}

// ---------- タブ ----------
export function renderTabs(root, screen) {
  for (const tab of root.querySelectorAll('#tabs [data-tab]')) {
    if (tab.dataset.tab === screen) setAttr(tab, 'aria-current', 'page');
    else if (tab.hasAttribute('aria-current')) tab.removeAttribute('aria-current');
  }
}

// ---------- 設定 ----------
const TEXT_FIELDS = [
  'latitude', 'longitude', 'relayUrl', 'notifyLeadMin', 'prepareLeadMin', 'tomorrowStart', 'workMin', 'shortBreakMin', 'longBreakMin',
  'cyclesBeforeLong', 'dimAfterMin', 'nightStart', 'nightEnd', 'plugLow', 'plugHigh', 'personA', 'personB',
];
const CHECK_FIELDS = ['nightEnabled', 'plugEnabled'];

// values: 入力欄に入れる値（保存済みの設定、または検証に失敗した入力そのまま）
export function renderSettings(root, { values, errors = {} }) {
  const form = byId(root, 'settings-form');
  for (const name of TEXT_FIELDS) {
    const v = values[name];
    form.elements[name].value = v === null || v === undefined ? '' : String(v);
    setText(form.querySelector(`[data-error="${name}"]`), errors[name] ?? '');
  }
  for (const name of CHECK_FIELDS) {
    form.elements[name].checked = values[name] === true || values[name] === 'on';
  }
}

export function readSettingsForm(root) {
  const form = byId(root, 'settings-form');
  const values = Object.fromEntries(TEXT_FIELDS.map((name) => [name, form.elements[name].value]));
  for (const name of CHECK_FIELDS) values[name] = form.elements[name].checked ? 'on' : '';
  return values;
}

export function renderPowerStatus(root, text) {
  setText(byId(root, 'power-status'), text);
}

export function renderReminderList(root, reminders) {
  const list = byId(root, 'rem-list');
  setChildren(list, JSON.stringify(reminders), () => {
    if (reminders.length === 0) return [make(root, 'li', 'rem-empty', 'まだ登録されていません')];
    return reminders.map((r) => {
      const li = make(root, 'li');
      const days = r.weekdays.map((d) => WEEKDAY_NAMES[d]).join('・');
      li.append(make(root, 'span', 'rem-text', `${r.time}　${r.title}（${days}）`));
      const remove = make(root, 'button', '', '削除');
      remove.type = 'button';
      remove.dataset.id = r.id;
      remove.setAttribute('aria-label', `${r.title}を削除`);
      li.append(remove);
      return li;
    });
  });
}

export function renderReminderErrors(root, errors = {}) {
  for (const name of ['title', 'weekdays', 'time']) {
    setText(root.querySelector(`[data-rem-error="${name}"]`), errors[name] ?? '');
  }
}

export function readReminderForm(root) {
  const form = byId(root, 'rem-form');
  return {
    title: form.elements.title.value,
    weekdays: [...form.querySelectorAll('[name=weekday]:checked')].map((el) => Number(el.value)),
    time: form.elements.time.value,
  };
}

export function resetReminderForm(root) {
  const form = byId(root, 'rem-form');
  form.elements.title.value = '';
  for (const el of form.querySelectorAll('[name=weekday]')) el.checked = false;
  form.elements.time.value = '08:00';
}

// ---------- 得点（ホーム: 見るだけ） ----------
// 「あと3点で〇〇」と、段階の区切りを入れたバー。目標がなければ null
function goalLine(root, score, goals) {
  const progress = goalProgress(score, goals);
  if (!progress) return null;
  const box = make(root, 'div', 'goal');
  const bar = make(root, 'span', 'goal-bar');
  bar.setAttribute('aria-hidden', 'true');
  const fill = make(root, 'i');
  fill.style.width = `${progress.ratio * 100}%`;
  bar.append(fill);
  const max = goals[goals.length - 1].points;
  for (const goal of goals.slice(0, -1)) {
    const mark = make(root, 'b');
    mark.style.left = `${(goal.points / max) * 100}%`;
    bar.append(mark);
  }
  box.append(make(root, 'span', 'goal-text', progress.next ? `あと${progress.left}点で${progress.next.title}` : `🎉 全部の段階に届きました`), bar);
  return box;
}

export function renderHomePoints(root, { points, settings, outdated }) {
  const box = byId(root, 'home-points');
  setHidden(box, !settings.relayUrl);
  // 得点を出すときは、ホームの並びを詰める
  setAttr(root.body, 'data-points', String(Boolean(settings.relayUrl)));
  if (!settings.relayUrl) return;
  const data = points.data?.data;
  const names = personNames(settings);
  setText(byId(root, 'p-message'), outdated ? '得点を使うには中継の更新が必要です' : data ? (points.error ? '得点を更新できません' : '') : points.error ? '得点を取得できません' : '得点を取得しています');

  setChildren(byId(root, 'p-scores'), JSON.stringify([data?.scores ?? null, data?.goals ?? null, names]), () => (data ? names.map((name, i) => {
    const li = make(root, 'li');
    li.append(make(root, 'span', 'score-name', name), make(root, 'span', 'score-value', String(data.scores[i]).replace('-', '−')));
    const goal = goalLine(root, data.scores[i], data.goals);
    if (goal) li.append(goal);
    return li;
  }) : []));
  setChildren(byId(root, 'p-items'), JSON.stringify(data?.items ?? null), () => (data?.items ?? []).map((item) => {
    const li = make(root, 'li');
    li.dataset.sign = item.points > 0 ? 'plus' : 'minus';
    li.append(make(root, 'span', 'si-title', item.title), make(root, 'span', 'si-points', signed(item.points)));
    return li;
  }));
  setChildren(byId(root, 'p-history'), JSON.stringify([data?.history ?? null, names]), () => (data?.history ?? []).map((entry) => {
    const li = make(root, 'li');
    li.dataset.sign = entry.points > 0 ? 'plus' : 'minus';
    li.append(
      make(root, 'span', 'sh-time', formatStamp(entry.atMs)),
      make(root, 'span', 'sh-name', names[entry.who]),
      make(root, 'span', 'si-title', entry.title),
      make(root, 'span', 'si-points', signed(entry.points)),
    );
    return li;
  }));
}

// ---------- 得点（操作: スマホ用の中継URLの端末だけ） ----------
function actionButton(root, text, className, data, label) {
  const button = make(root, 'button', className, text);
  button.type = 'button';
  Object.assign(button.dataset, data);
  if (label) button.setAttribute('aria-label', label);
  return button;
}

export function renderPoints(root, { points, settings, outdated, busy, status }) {
  const data = points.data?.data;
  const canEdit = points.data?.canEdit === true;
  const names = personNames(settings);
  const message = !settings.relayUrl ? '設定で中継URLを入れてください'
    : outdated ? '得点を使うには中継の更新が必要です'
    : !data ? (points.error ? '得点を取得できません。Wi-Fiと中継URLを確認してください' : '得点を取得しています')
    : !canEdit ? 'この端末では記録できません（スマホ用の中継URLが必要です）' : '';
  setText(byId(root, 'pt-message'), message);
  setText(byId(root, 'pt-status'), status);
  const body = byId(root, 'pt-body');
  setHidden(body, message !== '');
  // 送信中は二重に押せないようにする
  body.inert = busy;
  body.dataset.busy = String(busy);
  if (message !== '') return;

  setChildren(byId(root, 'pt-award'), JSON.stringify([data.items, data.scores, data.goals ?? null, names]), () => names.map((name, who) => {
    const section = make(root, 'section', 'pt-person');
    const score = data.scores[who];
    const head = make(root, 'div', 'pt-head');
    const use = actionButton(root, score < 0 ? '0に戻す' : '使って0にする', 'pt-small', { action: 'use', who: String(who), score: String(score) }, `${name}の得点を0にする`);
    use.disabled = score === 0;
    head.append(make(root, 'h2', '', `${name}　${String(score).replace('-', '−')}点`), use);
    section.append(head);
    const line = goalLine(root, score, data.goals);
    if (line) {
      section.append(line);
      const reached = goalProgress(score, data.goals).reached;
      const claims = make(root, 'div', 'pt-claims');
      for (const goal of reached) {
        claims.append(actionButton(root, `${goal.points}点で交換　${goal.title}`, 'pt-claim', { action: 'goal_claim', who: String(who), score: String(score), title: goal.title, points: String(goal.points) }, `${name}の${goal.points}点を${goal.title}と交換する`));
      }
      if (reached.length > 0) section.append(claims);
    }
    const grid = make(root, 'div', 'pt-buttons');
    for (const item of data.items) {
      const button = actionButton(root, `${item.title}　${signed(item.points)}`, 'pt-give', { action: 'award', who: String(who), id: item.id }, `${name}に${item.title}${signed(item.points)}点`);
      button.dataset.sign = item.points > 0 ? 'plus' : 'minus';
      grid.append(button);
    }
    section.append(grid);
    return section;
  }));
  setChildren(byId(root, 'pt-history'), JSON.stringify([data.history, names]), () => {
    if (data.history.length === 0) return [make(root, 'li', 'pack-empty', 'まだ記録がありません')];
    return data.history.map((entry) => {
      const li = make(root, 'li');
      li.append(
        make(root, 'span', 'pt-entry', `${formatStamp(entry.atMs)}　${names[entry.who]}　${entry.title} ${signed(entry.points)}`),
        actionButton(root, '取り消す', 'pt-small', { action: 'undo', id: entry.id }),
      );
      return li;
    });
  });
  // 目標が変わったときだけ作り直す（書きかけの入力を消さない）
  setText(byId(root, 'pt-goal-help'), data.goals ? `${data.goals.length === 0 ? 'まだ設定していません。' : ''}2人共通で、5段階まで決められます。点数は1〜999で、段階ごとに違う数にします。使わない段は空けておきます。` : 'ごほうび目標を使うには、中継（Code.gs）の更新が必要です。');
  setHidden(byId(root, 'pt-goals-form'), !data.goals);
  setChildren(byId(root, 'pt-goals'), JSON.stringify(data.goals ?? null), () => Array.from({ length: GOAL_ROWS }, (_, i) => {
    const goal = data.goals?.[i];
    const li = make(root, 'li', 'pt-item');
    const value = make(root, 'input');
    value.name = 'points';
    value.value = goal ? String(goal.points) : '';
    value.setAttribute('aria-label', `${i + 1}段階目の点数`);
    const title = make(root, 'input');
    title.name = 'title';
    title.maxLength = 20;
    title.value = goal?.title ?? '';
    title.placeholder = 'ごほうび';
    title.setAttribute('aria-label', `${i + 1}段階目のごほうび`);
    li.append(value, make(root, 'span', '', '点'), title);
    return li;
  }));
  // 項目が変わったときだけ作り直す（書きかけの入力を消さない）
  setChildren(byId(root, 'pt-items'), JSON.stringify(data.items), () => data.items.map((item) => {
    const li = make(root, 'li', 'pt-item');
    const title = make(root, 'input');
    title.name = 'title';
    title.maxLength = 20;
    title.value = item.title;
    title.setAttribute('aria-label', '項目の名前');
    const value = make(root, 'input');
    value.name = 'points';
    value.value = String(item.points);
    value.setAttribute('aria-label', '点数');
    li.append(title, value,
      actionButton(root, '保存', 'pt-small', { action: 'item_update', id: item.id }),
      actionButton(root, '削除', 'pt-small', { action: 'item_delete', id: item.id }, `${item.title}を削除`));
    return li;
  }));
}

// 目標に届いたお祝い（全画面）。winners は { who, title, points } の一覧
export function renderGoalOverlay(root, { winners, settings }) {
  setHidden(byId(root, 'goal-overlay'), winners.length === 0);
  if (winners.length === 0) return;
  const names = personNames(settings);
  setText(byId(root, 'goal-title'), `${winners.map((w) => names[w.who]).join('、')}、目標達成！`);
  setChildren(byId(root, 'goal-reward'), JSON.stringify([winners, names]), () => winners.map((w) => make(root, 'li', '',
    `${winners.length > 1 ? `${names[w.who]}　` : ''}${w.points}点　${w.title}`)));
}

const VOICE_STATES = {
  locked: '読み上げていません: 音が有効になっていません（画面をタップすると、次の伝言から読みます）',
  making: '読み上げの音声を作っています…',
  loading: '読み上げの音声を読み込んでいます…',
  playing: '読み上げました（聞こえないときは、タブレットの音量を確かめてください）',
  stopped: '読み上げを途中で止めました',
  slow: '読み上げていません: 音声の準備に時間がかかりすぎました',
  busy: '読み上げていません: 音声サービスが混み合っています',
  response: '読み上げていません: 音声サービスの返事が想定と違います',
  network: '読み上げていません: 音声サービスにつながりません',
  blocked: '読み上げていません: このブラウザが音の自動再生を止めています',
  unplayable: '読み上げていません: 受け取った音声を再生できません',
};

export function renderMessage(root, { view, overlay, nowMs, status, busy, voice }) {
  setHidden(byId(root, 'msg-overlay'), !overlay);
  if (overlay) {
    setText(byId(root, 'msg-time'), `${formatEventTime({ startMs: view.message.atMs, allDay: false }, nowMs)} の伝言`);
    setText(byId(root, 'msg-text'), view.message.text);
    setText(byId(root, 'msg-voice'), VOICE_STATES[voice] ?? '');
  }
  setText(byId(root, 'msg-status'), status);
  const m = view?.canSend ? view.message : null;
  setText(byId(root, 'msg-last'), m
    ? `最後の伝言「${m.text}」（${formatClock(m.atMs)}）: ${m.readAtMs === null ? 'まだ読まれていません' : `${formatClock(m.readAtMs)} に読まれました`}`
    : '');
  byId(root, 'msg-form').querySelector('button').disabled = busy;
}
