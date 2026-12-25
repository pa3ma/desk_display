import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTomorrowTime, tomorrowEvents, tomorrowCard, nextEvents } from '../src/core/tomorrow.js';

const H = 3600e3;
const at = (text) => Date.parse(`${text}+09:00`);
const DAY = at('2026-11-13T00:00:00'); // 明日の0時
const EVENING = at('2026-11-12T18:00:00');
const ev = (id, startH, lengthH = 1, allDay = false) => ({ id, title: id, startMs: DAY + startH * H, endMs: DAY + (startH + lengthH) * H, allDay });
const row = (item, c1, c2, count = 1) => ({ item, count, c1, c2 });
const packing = (lists) => ({ options: [], packages: {}, lists: Object.fromEntries(Object.entries(lists).map(([id, rows]) => [id, { startMs: DAY, rows }])) });
const card = (events, lists = {}, nowMs = EVENING, start = '17:00') => tomorrowCard({ events, packing: packing(lists), nowMs, start });

test('設定した時刻から、日本時間の0時まで出す', () => {
  assert.equal(isTomorrowTime(at('2026-11-12T16:59:59'), '17:00'), false);
  assert.equal(isTomorrowTime(at('2026-11-12T17:00:00'), '17:00'), true);
  assert.equal(isTomorrowTime(at('2026-11-12T23:59:59'), '17:00'), true);
  assert.equal(isTomorrowTime(at('2026-11-13T00:00:00'), '17:00'), false);
  assert.equal(isTomorrowTime(EVENING, ''), false);
  assert.equal(isTomorrowTime(EVENING, undefined), false);
});

test('時刻の前と、空欄のときはカードを作らない', () => {
  assert.equal(card([ev('a', 9)], {}, at('2026-11-12T16:00:00')), null);
  assert.equal(card([ev('a', 9)], {}, EVENING, ''), null);
});

test('明日にかかる予定だけを、終日・開始の早い順に選ぶ', () => {
  const events = [ev('夕方', 17), ev('今日', -5), ev('あさって', 24), ev('朝', 0), ev('終日', 0, 24, true), ev('今夜から', -2, 4)];
  assert.deepEqual(tomorrowEvents(events, EVENING).map((e) => e.id), ['終日', '今夜から', '朝', '夕方']);
});

test('予定がない日は空の一覧を返す', () => {
  assert.deepEqual(card([ev('あさって', 30)]), { events: [], more: 0 });
});

test('まだの持ち物を、2人とも・1人目・2人目に分ける', () => {
  const [event] = card([ev('a', 9)], { a: [
    row('水筒', false, false), row('タオル', true, false, 2), row('シューズ', false, true), row('塩タブ', true, true), row('', false, false),
  ] }).events;
  assert.equal(event.total, 4);
  assert.deepEqual(event.missing, { both: ['水筒'], c1: ['シューズ'], c2: ['タオル×2'] });
  assert.equal(event.left, 3);
});

test('全部チェック済みと、持ち物なしを区別できる', () => {
  const events = card([ev('a', 9), ev('b', 10), ev('c', 11)], { a: [row('水筒', true, true)], b: [row('', false, false)] }).events;
  assert.deepEqual(events.map((e) => [e.total, e.left]), [[1, 0], [0, 0], [0, 0]]);
});

test('昨日までに始まった予定は、持ち物を出さない', () => {
  const [event] = card([ev('a', -3, 10)], { a: [row('水筒', false, false)] }).events;
  assert.deepEqual([event.total, event.left], [0, 0]);
  assert.equal(event.started, true);
});

test('3件までにして、残りの件数を返す', () => {
  const result = card([ev('a', 8), ev('b', 9), ev('c', 10), ev('d', 11), ev('e', 12)]);
  assert.deepEqual(result.events.map((e) => e.id), ['a', 'b', 'c']);
  assert.equal(result.more, 2);
});

test('受け取った予定と持ち物は変えない', () => {
  const events = [ev('b', 10), ev('a', 9)];
  const lists = { a: [row('水筒', false, false)] };
  const before = JSON.stringify([events, lists]);
  card(events, lists);
  assert.equal(JSON.stringify([events, lists]), before);
});

test('次の予定: カードがなければ、これまでどおり早い順に2件', () => {
  const events = [ev('あさって', 30), ev('明日', 9), ev('今夜', -4)];
  const r = nextEvents(events, null, EVENING);
  assert.deepEqual([r.events.map((e) => e.id), r.cardFirst], [['今夜', '明日'], false]);
});

test('次の予定: 今日の残りがあれば今日の分だけを、カードの上に出す', () => {
  const events = [ev('あさって', 30), ev('明日', 9), ev('今夜', -4), ev('朝の用事', -20)];
  const r = nextEvents(events, card(events), EVENING);
  assert.deepEqual([r.events.map((e) => e.id), r.cardFirst], [['今夜'], false]);
});

test('次の予定: 今日の残りがなければ、カードを先にして明日より後の予定を出す', () => {
  const events = [ev('あさって', 30), ev('明日', 9), ev('来週', 150), ev('再来週', 300)];
  const r = nextEvents(events, card(events), EVENING);
  assert.deepEqual([r.events.map((e) => e.id), r.cardFirst], [['あさって', '来週'], true]);
});
