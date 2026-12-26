import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReader, READ_DELAY_MS, READ_LIMIT_MS } from '../src/ui/reader.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

// 音声の準備と待ち時間を、テストから1つずつ終わらせる
function setup({ play = async () => {} } = {}) {
  const log = [], speech = [], waits = [], states = [];
  const audio = {
    src: '',
    play() { log.push(`play ${this.src}`); return play(); },
    pause() { log.push('pause'); },
    load() { log.push('load'); },
  };
  const reader = createReader({
    audio,
    makeSpeech: (text) => new Promise((resolve) => speech.push({ text, resolve })),
    wait: (ms) => new Promise((resolve) => waits.push({ ms, resolve })),
    onState: (state) => states.push(state),
  });
  const finishWait = (ms, nth = 0) => waits.filter((w) => w.ms === ms)[nth].resolve();
  const chimeEnds = (nth) => finishWait(READ_DELAY_MS, nth);
  const timeUp = (nth) => finishWait(READ_LIMIT_MS, nth);
  return { log, speech, states, reader, chimeEnds, timeUp };
}

test('読み上げ: 音声が先にできても、通知音が鳴り終わってから再生する', async () => {
  const { log, speech, states, reader, chimeEnds } = setup();
  reader.read('帰るよ');
  assert.equal(speech[0].text, '帰るよ');
  speech[0].resolve({ url: 'u1' });
  await settle();
  assert.deepEqual(log, []);
  chimeEnds();
  await settle();
  assert.deepEqual(log, ['play u1']);
  assert.deepEqual(states, ['making', 'loading', 'playing']);
});

test('読み上げ: 通知音のあとに音声ができたら、できしだい再生する', async () => {
  const { log, speech, reader, chimeEnds } = setup();
  reader.read('帰るよ');
  chimeEnds();
  await settle();
  assert.deepEqual(log, []);
  speech[0].resolve({ url: 'u1' });
  await settle();
  assert.deepEqual(log, ['play u1']);
});

test('読み上げ: 読み始める前に画面に触れても、読み上げは止めない', async () => {
  const { log, speech, states, reader, chimeEnds } = setup();
  reader.read('帰るよ');
  reader.touch(); // 通知音の途中
  chimeEnds();
  await settle();
  reader.touch(); // 音声の準備中
  speech[0].resolve({ url: 'u1' });
  await settle();
  assert.deepEqual(log, ['play u1']);
  assert.equal(states.at(-1), 'playing');
});

test('読み上げ: 読んでいる途中で画面に触れたら止める', async () => {
  const { log, speech, reader, chimeEnds } = setup();
  reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  chimeEnds();
  await settle();
  reader.touch();
  assert.deepEqual(log, ['play u1', 'pause']);
});

test('読み上げ: 音声を作れなければ、再生せずに理由を伝える', async () => {
  const { log, speech, states, reader, chimeEnds } = setup();
  reader.read('帰るよ');
  speech[0].resolve({ error: 'busy' });
  chimeEnds();
  await settle();
  assert.deepEqual(log, []);
  assert.deepEqual(states, ['making', 'busy']);
});

test('読み上げ: 再生を断られたら、理由を伝える', async () => {
  for (const [name, state] of [['NotAllowedError', 'blocked'], ['NotSupportedError', 'unplayable']]) {
    const { speech, states, reader, chimeEnds } = setup({ play: async () => { throw Object.assign(new Error(), { name }); } });
    reader.read('帰るよ');
    speech[0].resolve({ url: 'u1' });
    chimeEnds();
    await settle();
    assert.deepEqual(states, ['making', 'loading', state]);
  }
});

test('読み上げ: 時間内に音声ができなければあきらめ、あとからも鳴らさない', async () => {
  const { log, speech, states, reader, chimeEnds, timeUp } = setup();
  reader.read('帰るよ');
  chimeEnds();
  timeUp();
  await settle();
  speech[0].resolve({ url: 'u1' });
  await settle();
  assert.equal(log.includes('play u1'), false);
  assert.deepEqual(states, ['making', 'slow']);
});

test('読み上げ: 再生が始まらないまま時間が過ぎたら、止めてあきらめる', async () => {
  const { log, speech, states, reader, chimeEnds, timeUp } = setup({ play: () => new Promise(() => {}) });
  reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  chimeEnds();
  await settle();
  timeUp();
  await settle();
  assert.deepEqual(log, ['play u1', 'pause']);
  assert.deepEqual(states, ['making', 'loading', 'slow']);
});

test('読み上げ: 読み始めたあとは、時間が過ぎても止めない', async () => {
  const { log, speech, reader, chimeEnds, timeUp } = setup();
  reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  chimeEnds();
  await settle();
  timeUp();
  await settle();
  assert.deepEqual(log, ['play u1']);
});

test('読み上げ: 「読んだ」などで止めたら、あとから鳴らない', async () => {
  const { log, speech, states, reader, chimeEnds } = setup();
  reader.stop();
  assert.deepEqual(states, []); // 読んでいないときは状態を変えない
  reader.read('帰るよ');
  reader.stop();
  speech[0].resolve({ url: 'u1' });
  chimeEnds();
  await settle();
  assert.equal(log.includes('play u1'), false);
  assert.deepEqual(states, ['making', 'stopped']);
});

test('読み上げ: 新しい伝言が来たら、前の伝言は読まない', async () => {
  const { log, speech, reader, chimeEnds, timeUp } = setup();
  reader.read('1つめ');
  reader.read('2つめ');
  speech[0].resolve({ url: 'u1' });
  chimeEnds(0);
  timeUp(0);
  await settle();
  speech[1].resolve({ url: 'u2' });
  chimeEnds(1);
  await settle();
  assert.deepEqual(log.filter((l) => l.startsWith('play')), ['play u2']);
});

test('読み上げ: 最初のタッチで再生の許可を得ておく', () => {
  const { log, reader } = setup();
  reader.unlock();
  assert.deepEqual(log, ['load']);
});
