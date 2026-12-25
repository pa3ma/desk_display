import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReader, READ_LIMIT_MS } from '../src/ui/reader.js';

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
  return { log, speech, waits, states, reader };
}

test('読み上げ: 音声ができたらすぐ再生する', async () => {
  const { log, speech, states, reader } = setup();
  reader.read('帰るよ');
  assert.equal(speech[0].text, '帰るよ');
  assert.deepEqual(log, []);
  speech[0].resolve({ url: 'u1' });
  await settle();
  assert.deepEqual(log, ['play u1']);
  assert.deepEqual(states, ['making', 'loading', 'playing']);
});

test('読み上げ: 音声を作れなければ、再生せずに理由を伝える', async () => {
  const { log, speech, states, reader } = setup();
  reader.read('帰るよ');
  speech[0].resolve({ error: 'busy' });
  await settle();
  assert.deepEqual(log, []);
  assert.deepEqual(states, ['making', 'busy']);
});

test('読み上げ: 再生を断られたら、理由を伝える', async () => {
  for (const [name, state] of [['NotAllowedError', 'blocked'], ['NotSupportedError', 'unplayable']]) {
    const { speech, states, reader } = setup({ play: async () => { throw Object.assign(new Error(), { name }); } });
    reader.read('帰るよ');
    speech[0].resolve({ url: 'u1' });
    await settle();
    assert.deepEqual(states, ['making', 'loading', state]);
  }
});

test('読み上げ: 時間内に音声ができなければあきらめ、あとからも鳴らさない', async () => {
  const { log, speech, waits, states, reader } = setup();
  reader.read('帰るよ');
  assert.equal(waits[0].ms, READ_LIMIT_MS);
  waits[0].resolve();
  await settle();
  assert.deepEqual(states, ['making', 'slow']);
  speech[0].resolve({ url: 'u1' });
  await settle();
  assert.equal(log.includes('play u1'), false);
  assert.deepEqual(states, ['making', 'slow']);
});

test('読み上げ: 再生が始まらないまま時間が過ぎたら、止めてあきらめる', async () => {
  const { log, speech, waits, states, reader } = setup({ play: () => new Promise(() => {}) });
  reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  await settle();
  waits[0].resolve();
  await settle();
  assert.deepEqual(log, ['play u1', 'pause']);
  assert.deepEqual(states, ['making', 'loading', 'slow']);
});

test('読み上げ: 読み始めたあとは、時間が過ぎても止めない', async () => {
  const { log, speech, waits, states, reader } = setup();
  reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  await settle();
  waits[0].resolve();
  await settle();
  assert.deepEqual(log, ['play u1']);
  assert.equal(states.at(-1), 'playing');
});

test('読み上げ: 再生の前に止めたら、あとから鳴らない', async () => {
  const { log, speech, waits, states, reader } = setup();
  reader.stop();
  assert.deepEqual(states, []); // 読んでいないときは状態を変えない
  reader.read('帰るよ');
  reader.stop();
  speech[0].resolve({ url: 'u1' });
  waits[0].resolve();
  await settle();
  assert.equal(log.includes('play u1'), false);
  assert.deepEqual(states, ['making', 'stopped']);
});

test('読み上げ: 再生中に止められる', async () => {
  const { log, speech, reader } = setup();
  reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  await settle();
  reader.stop();
  assert.deepEqual(log, ['play u1', 'pause']);
});

test('読み上げ: 新しい伝言が来たら、前の伝言は読まない', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('1つめ');
  reader.read('2つめ');
  speech[0].resolve({ url: 'u1' });
  waits[0].resolve();
  await settle();
  speech[1].resolve({ url: 'u2' });
  await settle();
  assert.deepEqual(log.filter((l) => l.startsWith('play')), ['play u2']);
});

test('読み上げ: 最初のタッチで再生の許可を得ておく', () => {
  const { log, reader } = setup();
  reader.unlock();
  assert.deepEqual(log, ['load']);
});
