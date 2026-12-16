import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyPacking, loadPacking, savePacking, addOption, removeOption, rowsFor, addRow, setRowItem,
  setRowCheck, setRowCount, removeRow, prunePacking, addOptionToRow, MAX_OPTIONS, MAX_ROWS, ITEM_MAX,
  DEFAULT_OPTIONS, PACKAGE_NAMES, savePackage, applyPackage, groupOptions, summarizeRows,
} from '../src/core/packing.js';
import { fakeStorage } from './helpers.js';

const at = (iso) => Date.parse(iso);
const EV = { id: 'e1', startMs: at('2026-12-07T09:00:00+09:00') };

test('loadPacking: 初めて開いたときは持ち物の初期リストを入れる', () => {
  assert.deepEqual(loadPacking(fakeStorage()), { options: DEFAULT_OPTIONS, lists: {}, packages: emptyPacking().packages });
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
      e1: { startMs: EV.startMs, rows: [{ item: '水筒', c1: true, c2: 'yes' }, { item: 3 }] },
      bad: { startMs: 'x', rows: [] },
    },
  };
  const data = loadPacking(fakeStorage({ 'desk.packing': JSON.stringify(raw) }));
  assert.deepEqual(data.options, ['水筒']);
  assert.deepEqual(rowsFor(data, 'e1'), [
    { item: '水筒', count: 1, c1: true, c2: false },
    { item: '', count: 1, c1: false, c2: false },
  ]);
  assert.equal(data.lists.bad, undefined);
});

test('savePacking と loadPacking で同じ内容に戻る', () => {
  const storage = fakeStorage();
  let data = addOption(emptyPacking(), '水筒').data;
  data = addRow(data, EV).data;
  data = setRowItem(data, EV.id, 0, '水筒');
  data = setRowCheck(data, EV.id, 0, 'c2', true);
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
  assert.deepEqual(rowsFor(r.data, EV.id), [{ item: '', count: 1, c1: false, c2: false }]);
  assert.equal(r.data.lists[EV.id].startMs, EV.startMs);
  let data = r.data;
  for (let i = 1; i < MAX_ROWS; i++) data = addRow(data, EV).data;
  assert.equal(rowsFor(data, EV.id).length, MAX_ROWS);
  assert.equal(addRow(data, EV).ok, false);
});

test('setRowItem と setRowCheck: 指定の行だけ変わり、元の値は変わらない', () => {
  let data = addRow(addRow(emptyPacking(), EV).data, EV).data;
  const before = JSON.stringify(data);
  const next = setRowCheck(setRowItem(data, EV.id, 1, '傘'), EV.id, 1, 'c1', true);
  assert.equal(JSON.stringify(data), before);
  assert.deepEqual(rowsFor(next, EV.id), [
    { item: '', count: 1, c1: false, c2: false },
    { item: '傘', count: 1, c1: true, c2: false },
  ]);
  const unchecked = setRowCheck(next, EV.id, 1, 'c1', false);
  assert.equal(rowsFor(unchecked, EV.id)[1].c1, false);
});

test('removeRow: 行を消す。最後の行を消したら予定の表ごと消す', () => {
  let data = addRow(addRow(emptyPacking(), EV).data, EV).data;
  data = setRowItem(data, EV.id, 1, '傘');
  const one = removeRow(data, EV.id, 0);
  assert.deepEqual(rowsFor(one, EV.id), [{ item: '傘', count: 1, c1: false, c2: false }]);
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
  assert.deepEqual(rowsFor(five, EV.id)[0], { item: '塩タブ', count: 5, c1: false, c2: false });
  assert.equal(rowsFor(setRowCount(data, EV.id, 0, '3'), EV.id)[0].count, 3);
  assert.equal(rowsFor(setRowCount(data, EV.id, 0, -1), EV.id)[0].count, 0);
  assert.equal(rowsFor(setRowCount(data, EV.id, 0, 150), EV.id)[0].count, 99);
  assert.equal(rowsFor(setRowCount(data, EV.id, 0, 'abc'), EV.id)[0].count, 0);
});

test('loadPacking: 個数が無い古い行は1個として読む', () => {
  const raw = { options: [], lists: { e1: { startMs: EV.startMs, rows: [{ item: '水筒', c1: false, c2: false }] } } };
  assert.equal(rowsFor(loadPacking(fakeStorage({ 'desk.packing': JSON.stringify(raw) })), 'e1')[0].count, 1);
});

test('パッケージの大分類は通常練習・練習試合・大会で、初めは空', () => {
  assert.deepEqual(PACKAGE_NAMES, ['通常練習', '練習試合', '大会']);
  assert.deepEqual(emptyPacking().packages, { 通常練習: [], 練習試合: [], 大会: [] });
});

test('loadPacking: パッケージが無い古い保存データでも空のパッケージで読める。壊れた中身は捨てる', () => {
  assert.deepEqual(loadPacking(fakeStorage({ 'desk.packing': JSON.stringify({ options: [], lists: {} }) })).packages, emptyPacking().packages);
  const raw = { options: [], lists: {}, packages: { 大会: [{ item: '水筒', count: 2 }, { item: '水筒', count: 3 }, { item: '', count: 1 }, 5], 謎: [{ item: 'x', count: 1 }] } };
  const data = loadPacking(fakeStorage({ 'desk.packing': JSON.stringify(raw) }));
  assert.deepEqual(data.packages.大会, [{ item: '水筒', count: 2 }]);
  assert.equal(data.packages.謎, undefined);
});

test('savePackage: 表の中の選んだ行だけを、個数つきでパッケージに保存する（上書き）', () => {
  let data = addRow(addRow(addRow(emptyPacking(), EV).data, EV).data, EV).data;
  data = setRowCount(setRowItem(data, EV.id, 0, '塩タブ'), EV.id, 0, 5);
  data = setRowItem(data, EV.id, 1, '水筒');
  const saved = savePackage(data, '大会', rowsFor(data, EV.id));
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.data.packages.大会, [{ item: '塩タブ', count: 5 }, { item: '水筒', count: 1 }]);
  assert.deepEqual(saved.data.packages.通常練習, []);
  assert.equal(savePackage(data, '謎', rowsFor(data, EV.id)).ok, false);
  assert.equal(savePackage(emptyPacking(), '大会', []).ok, false);
});

test('applyPackage: パッケージの持ち物を予定の表に足す。すでにある持ち物は足さない。チェックは外れた状態', () => {
  let data = addRow(emptyPacking(), EV).data;
  data = setRowItem(data, EV.id, 0, '水筒');
  data = savePackage({ ...data, packages: { ...data.packages } }, '大会', [
    { item: '塩タブ', count: 5 }, { item: '水筒', count: 1 }, { item: 'タオル', count: 2 },
  ]).data;
  const r = applyPackage(data, EV, '大会');
  assert.equal(r.ok, true);
  assert.equal(r.added, 2);
  assert.deepEqual(rowsFor(r.data, EV.id), [
    { item: '水筒', count: 1, c1: false, c2: false },
    { item: '塩タブ', count: 5, c1: false, c2: false },
    { item: 'タオル', count: 2, c1: false, c2: false },
  ]);
  assert.equal(applyPackage(r.data, EV, '大会').added, 0);
  assert.equal(applyPackage(data, EV, '通常練習').ok, false);
});

test('applyPackage: 最大行数を超える分は足さず、足せた数を返す', () => {
  const items = Array.from({ length: MAX_ROWS + 3 }, (_, i) => ({ item: `品${i}`, count: 1 }));
  const data = { ...emptyPacking(), packages: { ...emptyPacking().packages, 大会: items } };
  const r = applyPackage(data, EV, '大会');
  assert.equal(r.ok, true);
  assert.equal(r.added, MAX_ROWS);
  assert.equal(rowsFor(r.data, EV.id).length, MAX_ROWS);
});

test('groupOptions: 「:」の前を中分類にして、最初に出た順に並べる。無いものは「その他」', () => {
  const g = groupOptions(['塩タブ', '着替え:上', 'ユニフォーム:上下', '着替え:下', '水筒']);
  assert.deepEqual(g, [
    { group: '着替え', items: ['着替え:上', '着替え:下'] },
    { group: 'ユニフォーム', items: ['ユニフォーム:上下'] },
    { group: 'その他', items: ['塩タブ', '水筒'] },
  ]);
});

test('summarizeRows: 持ち物を選んだ行の数と、3710・KNDのチェック済みの数', () => {
  assert.deepEqual(summarizeRows([]), { total: 0, c1: 0, c2: 0 });
  const rows = [
    { item: '水筒', count: 1, c1: true, c2: false },
    { item: '', count: 1, c1: true, c2: true },
    { item: 'タオル', count: 2, c1: true, c2: true },
  ];
  assert.deepEqual(summarizeRows(rows), { total: 2, c1: 2, c2: 1 });
});

test('1つの予定に入れられる行は30行まで（パッケージも同じ）', () => {
  assert.equal(MAX_ROWS, 30);
});

test('旧形式の行は、項目名によらず並び順でチェックを引き継ぐ', () => {
  const raw = { options: [], lists: { e1: { startMs: EV.startMs, rows: [
    { item: '水筒', count: 2, old1: true, old2: false },
    { item: 'タオル', old1: false, old2: true },
  ] } } };
  const data = loadPacking({ getItem: () => JSON.stringify(raw) });
  assert.deepEqual(data.lists.e1.rows, [
    { item: '水筒', count: 2, c1: true, c2: false },
    { item: 'タオル', count: 1, c1: false, c2: true },
  ]);
});
