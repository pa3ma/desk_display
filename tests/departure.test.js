import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueDepartures } from '../src/core/departure.js';

const M = 60000;
const NOW = Date.parse('2026-11-12T10:00:00+09:00');
const ev = (min, extra = {}) => ({ id: 'e1', title: '通常練習', startMs: NOW + min * M, endMs: NOW + (min + 60) * M, allDay: false, ...extra });
const due = (events, notified = new Set(), prepareMin = 30, departMin = 10) =>
  dueDepartures(events, NOW, { prepareMin, departMin }, notified).map((d) => d.stage);

test('30分前は準備、10分前は出発を知らせる', () => {
  assert.deepEqual(due([ev(31)]), []);
  assert.deepEqual(due([ev(30)]), ['prepare']);
  assert.deepEqual(due([ev(10)]), ['depart']);
  assert.deepEqual(due([ev(0)]), []);
});

test('直前に登録した予定は、出発だけを知らせる', () => {
  assert.deepEqual(due([ev(5)]), ['depart']);
});

test('一度知らせた段階は繰り返さず、次の段階は知らせる', () => {
  const [first] = dueDepartures([ev(30)], NOW, { prepareMin: 30, departMin: 10 }, new Set());
  assert.deepEqual(due([ev(30)], new Set(first.keys)), []);
  assert.deepEqual(due([ev(10)], new Set([`prep:e1@${NOW + 10 * M}`])), ['depart']);
});

test('終日の予定は知らせない。準備は0で無効', () => {
  assert.deepEqual(due([ev(20, { allDay: true })]), []);
  assert.deepEqual(due([ev(20)], new Set(), 0), []);
});
