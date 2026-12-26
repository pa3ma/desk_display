import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goalProgress, newlyReached } from '../src/core/goal.js';

const [SEAL, PEN, MOVIE] = [{ title: 'シール', points: 5 }, { title: '文房具', points: 10 }, { title: '映画', points: 20 }];
const goals = [SEAL, PEN, MOVIE];

test('次の段階までの残りと、届いた段階、全体の割合', () => {
  assert.deepEqual(goalProgress(4, goals), { next: SEAL, left: 1, ratio: 0.2, reached: [] });
  assert.deepEqual(goalProgress(5, goals), { next: PEN, left: 5, ratio: 0.25, reached: [SEAL] });
  assert.deepEqual(goalProgress(16, goals), { next: MOVIE, left: 4, ratio: 0.8, reached: [SEAL, PEN] });
});

test('全部届いたら次の段階はない。超えてもバーは満タンまで', () => {
  assert.deepEqual(goalProgress(20, goals), { next: null, left: 0, ratio: 1, reached: goals });
  assert.equal(goalProgress(40, goals).ratio, 1);
});

test('マイナスの得点は、バーを0にして残りを多く出す', () => {
  assert.deepEqual(goalProgress(-2, goals), { next: SEAL, left: 7, ratio: 0, reached: [] });
});

test('目標がなければ null', () => {
  assert.equal(goalProgress(5, undefined), null);
  assert.equal(goalProgress(5, []), null);
});

test('段階に届くたびに1回だけ知らせる', () => {
  let r = newlyReached([0, 0], { scores: [4, 0], goals });
  assert.deepEqual(r, { winners: [], seen: [0, 0] });
  r = newlyReached(r.seen, { scores: [5, 0], goals });
  assert.deepEqual(r, { winners: [{ who: 0, ...SEAL }], seen: [5, 0] });
  r = newlyReached(r.seen, { scores: [7, 11], goals });
  assert.deepEqual(r, { winners: [{ who: 1, ...PEN }], seen: [5, 10] });
  assert.deepEqual(newlyReached(r.seen, { scores: [9, 11], goals }).winners, []);
});

test('交換して下がり、また届いたらもう一度知らせる', () => {
  const after = newlyReached([10, 0], { scores: [1, 0], goals });
  assert.deepEqual(after, { winners: [], seen: [0, 0] });
  assert.deepEqual(newlyReached(after.seen, { scores: [5, 0], goals }).winners, [{ who: 0, ...SEAL }]);
});

test('初めて見るときと記録が壊れたときは、記録だけして知らせない', () => {
  for (const seen of [null, 'x']) assert.deepEqual(newlyReached(seen, { scores: [12, 0], goals }), { winners: [], seen: [10, 0] });
});

test('未設定か古い中継では記録しない。設定した直後も、すでに届いている段階では知らせない', () => {
  for (const none of [undefined, []]) {
    const before = newlyReached([10, 0], { scores: [12, 0], goals: none });
    assert.deepEqual(before, { winners: [], seen: null });
    assert.deepEqual(newlyReached(before.seen, { scores: [12, 0], goals }).winners, []);
  }
});
