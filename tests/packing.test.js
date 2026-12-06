import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyPacking, loadPacking, savePacking, addOption, removeOption, rowsFor, addRow, setRowItem,
  setRowCheck, setRowCount, removeRow, prunePacking, addOptionToRow, MAX_OPTIONS, MAX_ROWS, ITEM_MAX,
  DEFAULT_OPTIONS, summarizeRows,
} from '../src/core/packing.js';
import { fakeStorage } from './helpers.js';

const at = (iso) => Date.parse(iso);
const EV = { id: 'e1', startMs: at('2026-12-07T09:00:00+09:00') };

test('loadPacking: 初めて開いたときは持ち物の初期リストを入れる', () => {
  assert.deepEqual(loadPacking(fakeStorage()), { options: DEFAULT_OPTIONS, lists: {} });
  assert.ok(DEFAULT_OPTIONS.includes('塩タブ') && DEFAULT_OPTIONS.includes('ユニフォーム:はちまき'));
  assert.ok(DEFAULT_OPTIONS.includes('保冷バッグ') && DEFAULT_OPTIONS.includes('シューズ'));
  assert.ok(DEFAULT_OPTIONS.length <= MAX_OPTIONS);
  assert.ok(DEFAULT_OPTIONS.every((name) => [...name].length <= ITEM_MAX));
});

test('loadPacking: 壊れた保存データは空の表として扱い、初期リストは入れない', () => {
  assert.deepEqual(loadPacking(fakeStorage({ 'desk.packing': '{壊れた' })), emptyPacking());
  assert.deepEqual(loadPacking(fakeStorage({ 'desk.packing': '[1,2]' })), emptyPacking());
});

test('loadPacking: 不正な行や選択肢は捨て、正しいものだけ残す', () => {
  const raw = {
    options: ['水筒', '  ', '水筒', 'あ'.repeat(ITEM_MAX + 1), 5],
    lists: {
      e1: { startMs: EV.startMs, rows: [{ item: '水筒', minato: true, kanade: 'yes' }, { item: 3 }] },
      bad: { startMs: 'x', rows: [] },
    },
  };
  const data = loadPacking(fakeStorage({ 'desk.packing': JSON.stringify(raw) }));
  assert.deepEqual(data.options, ['水筒']);
  assert.deepEqual(rowsFor(data, 'e1'), [
    { item: '水筒', count: 1, minato: true, kanade: false },
    { item: '', count: 1, minato: false, kanade: false },
  ]);
  assert.equal(data.lists.bad, undefined);
});

test('savePacking と loadPacking で同じ内容に戻る', () => {
  const storage = fakeStorage();
  let data = addOption(emptyPacking(), '水筒').data;
  data = addRow(data, EV).data;
  data = setRowItem(data, EV.id, 0, '水筒');
  data = setRowCheck(data, EV.id, 0, 'kanade', true);
  assert.equal(savePacking(storage, data).ok, true);
  assert.deepEqual(loadPacking(storage), data);
});

test('addOption: 前後の空白を除き、空・長すぎ・重複を扱う', () => {
  const a = addOption(emptyPacking(), '  タオル ');
  assert.equal(a.ok, true);
  assert.deepEqual(a.data.options, ['タオル']);
  assert.equal(addOption(emptyPacking(), '   ').ok, false);
  assert.equal(addOption(emptyPacking(), 'あ'.repeat(ITEM_MAX + 1)).ok, false);
  assert.equal(addOption(emptyPacking(), 'あ'.repeat(ITEM_MAX)).ok, true);
  const dup = addOption(a.data, 'タオル');
  assert.equal(dup.ok, true);
  assert.deepEqual(dup.data.options, ['タオル']);
});

test('addOption: 選択肢は最大数までで、それ以上は断る', () => {
  let data = emptyPacking();
  for (let i = 0; i < MAX_OPTIONS; i++) data = addOption(data, `品${i}`).data;
  assert.equal(data.options.length, MAX_OPTIONS);
  assert.equal(addOption(data, '余分').ok, false);
});

test('removeOption: その名前の選択肢だけ消す。既に行にある値は変えない', () => {
  let data = addOption(addOption(emptyPacking(), '水筒').data, 'タオル').data;
  data = addRow(data, EV).data;
  data = setRowItem(data, EV.id, 0, '水筒');
  const next = removeOption(data, '水筒');
  assert.deepEqual(next.options, ['タオル']);
  assert.equal(rowsFor(next, EV.id)[0].item, '水筒');
});

test('addRow: 空の行を末尾に足す。最大行数で止まる', () => {
  const r = addRow(emptyPacking(), EV);
  assert.equal(r.ok, true);
  assert.deepEqual(rowsFor(r.data, EV.id), [{ item: '', count: 1, minato: false, kanade: false }]);
  assert.equal(r.data.lists[EV.id].startMs, EV.startMs);
  let data = r.data;
  for (let i = 1; i < MAX_ROWS; i++) data = addRow(data, EV).data;
  assert.equal(rowsFor(data, EV.id).length, MAX_ROWS);
  assert.equal(addRow(data, EV).ok, false);
});

test('setRowItem と setRowCheck: 指定の行だけ変わり、元の値は変わらない', () => {
  let data = addRow(addRow(emptyPacking(), EV).data, EV).data;
  const before = JSON.stringify(data);
  const next = setRowCheck(setRowItem(data, EV.id, 1, '傘'), EV.id, 1, 'minato', true);
  assert.equal(JSON.stringify(data), before);
  assert.deepEqual(rowsFor(next, EV.id), [
    { item: '', count: 1, minato: false, kanade: false },
    { item: '傘', count: 1, minato: true, kanade: false },
  ]);
  const unchecked = setRowCheck(next, EV.id, 1, 'minato', false);
  assert.equal(rowsFor(unchecked, EV.id)[1].minato, false);
});

test('removeRow: 行を消す。最後の行を消したら予定の表ごと消す', () => {
  let data = addRow(addRow(emptyPacking(), EV).data, EV).data;
  data = setRowItem(data, EV.id, 1, '傘');
  const one = removeRow(data, EV.id, 0);
  assert.deepEqual(rowsFor(one, EV.id), [{ item: '傘', count: 1, minato: false, kanade: false }]);
  const none = removeRow(one, EV.id, 0);
  assert.equal(none.lists[EV.id], undefined);
});

test('prunePacking: 開始から24時間以上たった予定の表だけ消す', () => {
  const old = { id: 'old', startMs: at('2026-12-05T09:00:00+09:00') };
  const recent = { id: 'recent', startMs: at('2026-12-06T08:00:00+09:00') };
  const data = addRow(addRow(emptyPacking(), old).data, recent).data;
  const nowMs = at('2026-12-06T12:00:00+09:00');
  const pruned = prunePacking(data, nowMs);
  assert.equal(pruned.lists.old, undefined);
  assert.ok(pruned.lists.recent);
  assert.ok(prunePacking(data, at('2026-12-06T08:30:00+09:00')).lists.old, '24時間たつ前は残す');
});

test('addOptionToRow: 新しい持ち物を選択肢に足し、そのまま行に入れる。空なら何も変えない', () => {
  const data = addRow(emptyPacking(), EV).data;
  const r = addOptionToRow(data, EV.id, 0, ' 傘 ');
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.options, ['傘']);
  assert.equal(rowsFor(r.data, EV.id)[0].item, '傘');
  assert.equal(addOptionToRow(data, EV.id, 0, '  ').ok, false);
  assert.deepEqual(data.options, []);
});

test('setRowCount: 個数だけを変える。0〜99の整数に直し、数でなければ0にする', () => {
  let data = addRow(emptyPacking(), EV).data;
  data = setRowItem(data, EV.id, 0, '塩タブ');
  const before = JSON.stringify(data);
  const five = setRowCount(data, EV.id, 0, 5);
  assert.equal(JSON.stringify(data), before);
  assert.deepEqual(rowsFor(five, EV.id)[0], { item: '塩タブ', count: 5, minato: false, kanade: false });
  assert.equal(rowsFor(setRowCount(data, EV.id, 0, '3'), EV.id)[0].count, 3);
  assert.equal(rowsFor(setRowCount(data, EV.id, 0, -1), EV.id)[0].count, 0);
  assert.equal(rowsFor(setRowCount(data, EV.id, 0, 150), EV.id)[0].count, 99);
  assert.equal(rowsFor(setRowCount(data, EV.id, 0, 'abc'), EV.id)[0].count, 0);
});

test('loadPacking: 個数が無い古い行は1個として読む', () => {
  const raw = { options: [], lists: { e1: { startMs: EV.startMs, rows: [{ item: '水筒', minato: false, kanade: false }] } } };
  assert.equal(rowsFor(loadPacking(fakeStorage({ 'desk.packing': JSON.stringify(raw) })), 'e1')[0].count, 1);
});

test('summarizeRows: 持ち物を選んだ行の数と、3710・KNDのチェック済みの数', () => {
  assert.deepEqual(summarizeRows([]), { total: 0, minato: 0, kanade: 0 });
  const rows = [
    { item: '水筒', count: 1, minato: true, kanade: false },
    { item: '', count: 1, minato: true, kanade: true },
    { item: 'タオル', count: 2, minato: true, kanade: true },
  ];
  assert.deepEqual(summarizeRows(rows), { total: 2, minato: 2, kanade: 1 });
});
