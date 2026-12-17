import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergePacking } from '../src/core/packingSync.js';
import { emptyPacking, savePacking } from '../src/core/packing.js';
import { syncPacking } from '../src/services/packingSync.js';
import { fakeStorage } from './helpers.js';

const row = (item, c1 = false, c2 = false, count = 1) => ({ item, count, c1, c2 });
const doc = (lists = {}, options = [], packages = {}) => ({
  options, packages: { ...emptyPacking().packages, ...packages },
  lists: Object.fromEntries(Object.entries(lists).map(([id, rows]) => [id, { startMs: 1000, rows }])),
});

test('merge: 相手だけが足した表を取り込む', () => {
  const base = doc(), remote = doc({ e1: [row('水筒')] });
  assert.deepEqual(mergePacking(base, base, remote), remote);
});
test('merge: 自分だけが足した表を残す', () => {
  const base = doc(), local = doc({ e1: [row('水筒')] });
  assert.deepEqual(mergePacking(base, local, base), local);
});
test('merge: 相手が消した行は消える', () => {
  const base = doc({ e1: [row('水筒'), row('タオル')] }), remote = doc({ e1: [row('タオル')] });
  assert.deepEqual(mergePacking(base, base, remote), remote);
});
test('merge: 自分が表ごと消したら消える', () => {
  const base = doc({ e1: [row('水筒')] });
  assert.deepEqual(mergePacking(base, doc(), base), doc());
});
test('merge: 片方のチェックと、もう片方の行の追加が両方残る', () => {
  const base = doc({ e1: [row('水筒')] });
  const local = doc({ e1: [row('水筒', true)] });
  const remote = doc({ e1: [row('水筒'), row('タオル')] });
  assert.deepEqual(mergePacking(base, local, remote), doc({ e1: [row('水筒', true), row('タオル')] }));
});
test('merge: 同じ行の別の欄は両方残る', () => {
  const base = doc({ e1: [row('水筒')] });
  assert.deepEqual(
    mergePacking(base, doc({ e1: [row('水筒', true)] }), doc({ e1: [row('水筒', false, true, 3)] })),
    doc({ e1: [row('水筒', true, true, 3)] }),
  );
});
test('merge: 同じ欄を両方が変えたら、この端末の値', () => {
  const base = doc({ e1: [row('水筒')] });
  assert.deepEqual(
    mergePacking(base, doc({ e1: [row('水筒', false, false, 2)] }), doc({ e1: [row('水筒', false, false, 5)] })),
    doc({ e1: [row('水筒', false, false, 2)] }),
  );
});
test('merge: 未選択の行が複数あっても数が保たれる', () => {
  const base = doc(), local = doc({ e1: [row(''), row('')] });
  assert.deepEqual(mergePacking(base, local, base), local);
});
test('merge: 選択肢は両方の追加を残し、削除も伝わる', () => {
  const base = doc({}, ['a', 'b']);
  assert.deepEqual(mergePacking(base, doc({}, ['a', 'b', 'x']), doc({}, ['a', 'y'])).options, ['a', 'y', 'x']);
});
test('merge: パッケージは変えた側を採る', () => {
  const p = [{ item: '水筒', count: 1 }], q = [{ item: 'タオル', count: 2 }];
  const base = doc();
  const out = mergePacking(base, doc({}, [], { 大会: p }), doc({}, [], { 練習試合: q }));
  assert.deepEqual(out.packages.大会, p);
  assert.deepEqual(out.packages.練習試合, q);
});
test('merge: 初回（base なし）は両方を合わせ、チェックは消さない', () => {
  const out = mergePacking(null, doc({ e1: [row('水筒', true)] }, ['a']), doc({ e1: [row('水筒', false, true)], e2: [row('傘')] }, ['b']));
  assert.deepEqual(out, doc({ e1: [row('水筒', true, true)], e2: [row('傘')] }, ['b', 'a']));
});

// ---- 通信 ----
const settings = { relayUrl: 'https://script.google.com/macros/s/x/exec?token=t' };
function relay(initial = { rev: 0, data: null }) {
  const state = { ...initial, posts: 0, beforePost: null };
  const fetchFn = async (url, options = {}) => {
    assert.equal(new URL(url).searchParams.get('action'), 'packing');
    let body;
    if (options.method === 'POST') {
      state.posts++;
      state.beforePost?.();
      const req = JSON.parse(options.body);
      if (req.rev !== state.rev) body = { error: 'conflict' };
      else { state.rev++; state.data = req.data; body = { ok: true, rev: state.rev }; }
    } else body = { ok: true, rev: state.rev, data: state.data };
    return { ok: true, json: async () => body };
  };
  return { state, fetchFn };
}
const run = (storage, r, local) => syncPacking({ settings, storage, getLocal: () => local, fetchFn: r.fetchFn, nowMs: 2000 });

test('sync: 中継が空で、この端末が保存したことのない状態なら送らない', async () => {
  const r = relay();
  const res = await run(fakeStorage(), r, doc({}, ['初期']));
  assert.equal(res.status, 'ok');
  assert.equal(r.state.posts, 0);
});
test('sync: 中継が空で、この端末にデータがあれば送る', async () => {
  const s = fakeStorage(), r = relay(), local = doc({ e1: [row('水筒')] }, ['水筒']);
  savePacking(s, local);
  assert.equal((await run(s, r, local)).status, 'ok');
  assert.deepEqual(r.state.data, local);
});
test('sync: 保存したことのない端末は、初期リストを混ぜずに中継の内容になる', async () => {
  const remote = doc({ e1: [row('傘')] }, ['傘']);
  const r = relay({ rev: 3, data: remote });
  const res = await run(fakeStorage(), r, doc({}, ['初期']));
  assert.deepEqual(res.data, remote);
  assert.equal(r.state.posts, 0);
});
test('sync: 送る直前に他の端末が書いたら、取り直して合わせる', async () => {
  const s = fakeStorage(), local = doc({ e1: [row('水筒')] });
  savePacking(s, local);
  const r = relay();
  r.state.beforePost = () => {
    r.state.beforePost = null;
    r.state.rev = 1; r.state.data = doc({ e2: [row('傘')] });
  };
  assert.equal((await run(s, r, local)).status, 'ok');
  assert.deepEqual(Object.keys(r.state.data.lists).sort(), ['e1', 'e2']);
});
test('sync: 通信中にこの端末で加えた変更を消さない', async () => {
  const s = fakeStorage(); let local = doc({ e1: [row('水筒')] });
  savePacking(s, local);
  const r = relay();
  r.state.beforePost = () => { local = doc({ e1: [row('水筒', true)] }); };
  const res = await syncPacking({ settings, storage: s, getLocal: () => local, fetchFn: r.fetchFn, nowMs: 2000 });
  assert.deepEqual(res.data, local);
});
test('sync: 古い中継は outdated、通信失敗は error、URL 未設定は off', async () => {
  const old = { fetchFn: async () => ({ ok: true, json: async () => ({ error: 'bad_request' }) }) };
  assert.equal((await run(fakeStorage(), old, doc())).status, 'outdated');
  const down = { fetchFn: async () => { throw new Error('x'); } };
  assert.equal((await run(fakeStorage(), down, doc())).status, 'error');
  assert.equal((await syncPacking({ settings: { relayUrl: '' }, storage: fakeStorage() })).status, 'off');
});
