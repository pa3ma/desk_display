// 持ち物確認表。予定ごとの持ち物の行と、持ち物の選択肢を端末の localStorage にだけ保存する。
// Packing = { options: string[], lists: { [eventId]: { startMs, rows: Row[] } } }
// Row = { item: string（空なら未選択）, count: 0〜99 の整数, c1: boolean, c2: boolean }
// packages = { 通常練習|練習試合|大会: [{ item, count }] }（予定の表にまとめて足す持ち物の組）
// 変更の関数はどれも新しいオブジェクトを返し、受け取った値は変えない。
const KEY = 'desk.packing';
export const MAX_OPTIONS = 40;
export const MAX_ROWS = 30;
export const ITEM_MAX = 20;
export const COUNT_MAX = 99;
export const PACKAGE_NAMES = Object.freeze(['通常練習', '練習試合', '大会']);

// 初めて開いたときに入れておく持ち物（個数は別に管理する）
export const DEFAULT_OPTIONS = Object.freeze([
  '塩タブ', '着替え:下着', '着替え:上', '着替え:下', '着替え:靴下', '着替え:Tシャツ', '着替え:ハーフパンツ',
  '着替え:膝あて', 'タオル', '洗濯袋', 'ビニール袋', '保冷剤', '保冷バッグ', 'もぐもぐ(固形・ゼリー)', '水筒', '黒バッグ',
  'ハンカチ', 'ティッシュ', 'ユニフォーム:上下', 'ユニフォーム:靴下 白', 'ユニフォーム:靴下 青',
  'ユニフォーム:ビブス', 'ユニフォーム:はちまき', 'シューズ',
]);
const KEEP_AFTER_MS = 24 * 3600e3;

function emptyPackages() {
  return Object.fromEntries(PACKAGE_NAMES.map((name) => [name, []]));
}

export function emptyPacking() {
  return { options: [], lists: {}, packages: emptyPackages() };
}

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  const length = [...name].length;
  return length >= 1 && length <= ITEM_MAX ? name : null;
}

// 個数。無いときは1個、数でないときは0個
function cleanCount(value) {
  if (value === undefined) return 1;
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(COUNT_MAX, Math.max(0, n)) : 0;
}

function cleanRow(value) {
  if (!value || typeof value !== 'object') return null;
  // 持ち物の名前が壊れていたら、行は残して未選択にする
  const item = cleanName(value.item) ?? '';
  const [c1, c2] = 'c1' in value || 'c2' in value ? [value.c1, value.c2] : legacyChecks(value);
  return { item, count: cleanCount(value.count), c1: c1 === true, c2: c2 === true };
}

// 以前の版はチェック欄の項目名が違った。item・count のあとに、1人目・2人目の順で入っている
function legacyChecks(value) {
  return Object.entries(value).filter(([key]) => key !== 'item' && key !== 'count').map(([, v]) => v);
}

export function loadPacking(storage) {
  // 保存したことが一度もなければ、初期リストから始める
  if (storage.getItem(KEY) === null) return { ...emptyPacking(), options: [...DEFAULT_OPTIONS] };
  let raw;
  try { raw = JSON.parse(storage.getItem(KEY)); } catch { return emptyPacking(); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyPacking();

  const options = [];
  for (const value of Array.isArray(raw.options) ? raw.options : []) {
    const name = cleanName(value);
    if (name !== null && !options.includes(name) && options.length < MAX_OPTIONS) options.push(name);
  }

  const lists = {};
  for (const [id, list] of Object.entries(raw.lists ?? {})) {
    if (id === '' || !list || typeof list !== 'object' || !Number.isFinite(list.startMs)) continue;
    const rows = (Array.isArray(list.rows) ? list.rows : []).map(cleanRow).filter((r) => r !== null);
    if (rows.length > 0) lists[id] = { startMs: list.startMs, rows: rows.slice(0, MAX_ROWS) };
  }

  const packages = emptyPackages();
  for (const name of PACKAGE_NAMES) {
    const seen = new Set();
    for (const entry of Array.isArray(raw.packages?.[name]) ? raw.packages[name] : []) {
      const item = cleanName(entry?.item);
      if (item === null || seen.has(item) || seen.size >= MAX_ROWS) continue;
      seen.add(item);
      packages[name].push({ item, count: cleanCount(entry.count) });
    }
  }
  return { options, lists, packages };
}

export function savePacking(storage, data) {
  try {
    storage.setItem(KEY, JSON.stringify(data));
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export function addOption(data, value) {
  const name = cleanName(value);
  if (name === null) return { ok: false, error: `持ち物の名前は1〜${ITEM_MAX}文字で入力してください` };
  if (data.options.includes(name)) return { ok: true, data };
  if (data.options.length >= MAX_OPTIONS) return { ok: false, error: `選択肢は${MAX_OPTIONS}件までです` };
  return { ok: true, data: { ...data, options: [...data.options, name] } };
}

export function removeOption(data, name) {
  return { ...data, options: data.options.filter((o) => o !== name) };
}

export function rowsFor(data, eventId) {
  return (data.lists[eventId]?.rows ?? []).map((r) => ({ ...r }));
}

// 予定の表に空の行を1つ足す。event = { id, startMs }
export function addRow(data, event) {
  const current = data.lists[event.id] ?? { startMs: event.startMs, rows: [] };
  if (current.rows.length >= MAX_ROWS) return { ok: false, error: `1つの予定に入れるのは${MAX_ROWS}行までです` };
  const row = { item: '', count: 1, c1: false, c2: false };
  return {
    ok: true,
    data: { ...data, lists: { ...data.lists, [event.id]: { startMs: current.startMs, rows: [...current.rows, row] } } },
  };
}

function mapRow(data, eventId, index, change) {
  const list = data.lists[eventId];
  if (!list || index < 0 || index >= list.rows.length) return data;
  const rows = list.rows.map((r, i) => (i === index ? { ...r, ...change } : r));
  return { ...data, lists: { ...data.lists, [eventId]: { ...list, rows } } };
}

export function setRowItem(data, eventId, index, item) {
  return mapRow(data, eventId, index, { item: item === '' ? '' : cleanName(item) ?? '' });
}

export function setRowCount(data, eventId, index, value) {
  return mapRow(data, eventId, index, { count: cleanCount(value) });
}

// who は 'c1' か 'c2'
export function setRowCheck(data, eventId, index, who, checked) {
  if (who !== 'c1' && who !== 'c2') return data;
  return mapRow(data, eventId, index, { [who]: checked === true });
}

export function removeRow(data, eventId, index) {
  const list = data.lists[eventId];
  if (!list || index < 0 || index >= list.rows.length) return data;
  const rows = list.rows.filter((_, i) => i !== index);
  const lists = { ...data.lists };
  if (rows.length === 0) delete lists[eventId];
  else lists[eventId] = { ...list, rows };
  return { ...data, lists };
}

// 開始から24時間以上たった予定の表を消す（端末に溜め続けないため）
export function prunePacking(data, nowMs) {
  const lists = {};
  for (const [id, list] of Object.entries(data.lists)) {
    if (list.startMs + KEEP_AFTER_MS > nowMs) lists[id] = list;
  }
  return { ...data, lists };
}

// 予定の表の要約: 持ち物を選んだ行の数と、3710・KND のチェック済みの数
export function summarizeRows(rows) {
  const chosen = rows.filter((r) => r.item !== '');
  return {
    total: chosen.length,
    c1: chosen.filter((r) => r.c1).length,
    c2: chosen.filter((r) => r.c2).length,
  };
}

// 行の中で新しい持ち物を書いたとき: 選択肢に足し、その行に入れる
export function addOptionToRow(data, eventId, index, value) {
  const added = addOption(data, value);
  if (!added.ok) return added;
  return { ok: true, data: setRowItem(added.data, eventId, index, value) };
}

// 表の中の持ち物（未選択の行は除く）を、その大分類のパッケージとして上書き保存する
export function savePackage(data, name, rows) {
  if (!PACKAGE_NAMES.includes(name)) return { ok: false, error: '大分類を選んでください' };
  const seen = new Set();
  const items = [];
  for (const row of rows) {
    if (row.item === '' || seen.has(row.item)) continue;
    seen.add(row.item);
    items.push({ item: row.item, count: cleanCount(row.count) });
  }
  if (items.length === 0) return { ok: false, error: '持ち物を選んだ行がありません' };
  return { ok: true, data: { ...data, packages: { ...data.packages, [name]: items } } };
}

// パッケージの持ち物を予定の表の末尾に足す。表にすでにある持ち物は足さない。チェックは外れた状態で入る
export function applyPackage(data, event, name) {
  const items = PACKAGE_NAMES.includes(name) ? data.packages[name] : [];
  if (items.length === 0) return { ok: false, error: `${name}のパッケージはまだ空です` };
  const current = data.lists[event.id] ?? { startMs: event.startMs, rows: [] };
  const have = new Set(current.rows.map((r) => r.item));
  const rows = [...current.rows];
  let added = 0;
  for (const { item, count } of items) {
    if (have.has(item)) continue;
    if (rows.length >= MAX_ROWS) break;
    rows.push({ item, count, c1: false, c2: false });
    added++;
  }
  if (added === 0) return { ok: true, added, data };
  return { ok: true, added, data: { ...data, lists: { ...data.lists, [event.id]: { startMs: current.startMs, rows } } } };
}

// 持ち物名の「:」の前を中分類にする。最初に出た順に並べ、「:」の無いものは最後の「その他」へ
export function groupOptions(options) {
  const groups = new Map();
  const others = [];
  for (const name of options) {
    const i = name.indexOf(':');
    if (i <= 0) { others.push(name); continue; }
    const group = name.slice(0, i);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(name);
  }
  const result = [...groups].map(([group, items]) => ({ group, items }));
  if (others.length > 0) result.push({ group: 'その他', items: others });
  return result;
}
