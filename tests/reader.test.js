import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReader, READ_DELAY_MS } from '../src/ui/reader.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

// 音声の準備と待ち時間を、テストから1つずつ終わらせる
function setup({ play = async () => {} } = {}) {
  const log = [];
  const audio = {
    src: '',
    play() { log.push(`play ${this.src}`); return play(); },
    pause() { log.push('pause'); },
    load() { log.push('load'); },
  };
  const speech = [], waits = [];
  const reader = createReader({
    audio,
    makeSpeech: (text) => new Promise((resolve) => speech.push({ text, resolve })),
    wait: (ms) => new Promise((resolve) => waits.push({ ms, resolve })),
  });
  return { log, speech, waits, reader };
}

test('読み上げ: 通知音が鳴り終わり、音声もできてから再生する', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('帰るよ');
  assert.equal(speech[0].text, '帰るよ');
  assert.equal(waits[0].ms, READ_DELAY_MS);
  assert.ok(READ_DELAY_MS >= 10000);
  speech[0].resolve('u1');
  await settle();
  assert.deepEqual(log, []);
  waits[0].resolve();
  await settle();
  assert.deepEqual(log, ['play u1']);
});

test('読み上げ: 音声を作れなければ何も再生しない', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('帰るよ');
  speech[0].resolve(null);
  waits[0].resolve();
  await settle();
  assert.deepEqual(log, []);
});

test('読み上げ: 再生の前に止めたら、あとから鳴らない', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('帰るよ');
  reader.stop();
  speech[0].resolve('u1');
  waits[0].resolve();
  await settle();
  assert.equal(log.includes('play u1'), false);
});

test('読み上げ: 再生中に止められる', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('帰るよ');
  speech[0].resolve('u1');
  waits[0].resolve();
  await settle();
  reader.stop();
  assert.deepEqual(log, ['play u1', 'pause']);
});

test('読み上げ: 新しい伝言が来たら、前の伝言は読まない', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('1つめ');
  reader.read('2つめ');
  speech[0].resolve('u1');
  speech[1].resolve('u2');
  waits.forEach((w) => w.resolve());
  await settle();
  assert.deepEqual(log.filter((l) => l.startsWith('play')), ['play u2']);
});

test('読み上げ: 再生を断られても例外を出さない', async () => {
  const { speech, waits, reader } = setup({ play: async () => { throw new Error('NotAllowedError'); } });
  const reading = reader.read('帰るよ');
  speech[0].resolve('u1');
  waits[0].resolve();
  await assert.doesNotReject(reading);
});

test('読み上げ: 最初のタッチで再生の許可を得ておく', () => {
  const { log, reader } = setup();
  reader.unlock();
  assert.deepEqual(log, ['load']);
});
