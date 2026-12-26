import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePoints, loadPointsData, sendPointsOp } from '../src/services/points.js';

const DATA = {
  items: [{ id: 'd1', title: '良いことをした', points: 1 }],
  scores: [3, -2],
  history: [{ id: 'h1', who: 1, title: '悪いことをした', points: -1, atMs: 1000 }],
};
const settings = { relayUrl: 'https://script.google.com/x/exec?token=t' };
const reply = (body, ok = true) => { const urls = []; const options = []; const fn = async (u, o) => { urls.push(u); options.push(o); return { ok, json: async () => body }; }; fn.urls = urls; fn.options = options; return fn; };

test('正しい応答は data と canEdit になる', () => {
  assert.deepEqual(parsePoints({ ok: true, canEdit: true, data: DATA }), { canEdit: true, data: DATA });
});

test('形式が違う応答はエラー', () => {
  for (const bad of [[], { error: 'bad_request' }, { ok: true, data: null }, { ok: true, data: { ...DATA, scores: [1] } },
    { ok: true, data: { ...DATA, items: [{ id: 'a', title: 'x', points: 'y' }] } },
    { ok: true, data: { ...DATA, history: [{ id: 'h', who: 2, title: 'x', points: 1, atMs: 1 }] } }]) {
    assert.throws(() => parsePoints(bad));
  }
});

test('目標は、あれば受け取り、更新前の中継ならないまま使える', () => {
  const withGoals = { ...DATA, goals: [{ title: 'シール', points: 5 }, { title: '文房具', points: 10 }] };
  assert.deepEqual(parsePoints({ ok: true, canEdit: true, data: withGoals }).data, withGoals);
  assert.deepEqual(parsePoints({ ok: true, canEdit: true, data: { ...DATA, goals: [] } }).data.goals, []);
  assert.equal('goals' in parsePoints({ ok: true, canEdit: true, data: DATA }).data, false);
  for (const goals of [null, [null], [{ title: '', points: 1 }], [{ title: 'x', points: 0 }], [{ title: 'x', points: '1' }]]) {
    assert.throws(() => parsePoints({ ok: true, data: { ...DATA, goals } }), JSON.stringify(goals));
  }
});

test('読み込みは action=points を付ける', async () => {
  const fetchFn = reply({ ok: true, canEdit: false, data: DATA });
  assert.equal((await loadPointsData(settings, fetchFn)).canEdit, false);
  assert.match(fetchFn.urls[0], /action=points/);
});

test('中継が古いときは outdated と分かる', async () => {
  for (const body of [{ error: 'bad_request' }, { error: 'forbidden' }]) {
    await assert.rejects(loadPointsData(settings, reply(body)), { code: 'outdated' });
  }
});

test('操作は POST で送り、結果を返す', async () => {
  const fetchFn = reply({ ok: true, canEdit: true, data: DATA });
  const result = await sendPointsOp(settings, { op: 'award', who: 0, itemId: 'd1' }, fetchFn);
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, DATA);
  assert.equal(fetchFn.options[0].method, 'POST');
  assert.deepEqual(JSON.parse(fetchFn.options[0].body), { op: 'award', who: 0, itemId: 'd1' });
});

test('操作の失敗は理由を返し、例外にしない', async () => {
  assert.deepEqual(await sendPointsOp(settings, { op: 'undo' }, reply({ error: 'not_found' })), { ok: false, error: 'not_found' });
  assert.deepEqual(await sendPointsOp(settings, { op: 'undo' }, async () => { throw new Error('net'); }), { ok: false, error: 'network' });
});
