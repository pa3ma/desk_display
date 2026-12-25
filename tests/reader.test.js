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
  const speech = [], waits = [], states = [];
  const reader = createReader({
    audio,
    makeSpeech: (text) => new Promise((resolve) => speech.push({ text, resolve })),
    wait: (ms) => new Promise((resolve) => waits.push({ ms, resolve })),
    onState: (state) => states.push(state),
  });
  return { log, speech, waits, states, reader };
}

test('読み上げ: 通知音が鳴り終わり、音声もできてから再生する', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('帰るよ');
  assert.equal(speech[0].text, '帰るよ');
  assert.equal(waits[0].ms, READ_DELAY_MS);
  assert.ok(READ_DELAY_MS >= 10000);
  speech[0].resolve({ url: 'u1' });
  await settle();
  assert.deepEqual(log, []);
  waits[0].resolve();
  await settle();
  assert.deepEqual(log, ['play u1']);
});

test('読み上げ: 音声を作れなければ何も再生しない', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('帰るよ');
  speech[0].resolve({ error: 'busy' });
  waits[0].resolve();
  await settle();
  assert.deepEqual(log, []);
});

test('読み上げ: 再生の前に止めたら、あとから鳴らない', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('帰るよ');
  reader.stop();
  speech[0].resolve({ url: 'u1' });
  waits[0].resolve();
  await settle();
  assert.equal(log.includes('play u1'), false);
});

test('読み上げ: 再生中に止められる', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  waits[0].resolve();
  await settle();
  reader.stop();
  assert.deepEqual(log, ['play u1', 'pause']);
});

test('読み上げ: 新しい伝言が来たら、前の伝言は読まない', async () => {
  const { log, speech, waits, reader } = setup();
  reader.read('1つめ');
  reader.read('2つめ');
  speech[0].resolve({ url: 'u1' });
  speech[1].resolve({ url: 'u2' });
  waits.forEach((w) => w.resolve());
  await settle();
  assert.deepEqual(log.filter((l) => l.startsWith('play')), ['play u2']);
});

test('読み上げ: 再生を断られても例外を出さない', async () => {
  const { speech, waits, reader } = setup({ play: async () => { throw new Error('NotAllowedError'); } });
  const reading = reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  waits[0].resolve();
  await assert.doesNotReject(reading);
});

test('読み上げ: 最初のタッチで再生の許可を得ておく', () => {
  const { log, reader } = setup();
  reader.unlock();
  assert.deepEqual(log, ['load']);
});

test('読み上げの状態: 準備 → 再生 → 再生できた', async () => {
  const { speech, waits, states, reader } = setup();
  const reading = reader.read('帰るよ');
  speech[0].resolve({ url: 'u1' });
  waits[0].resolve();
  await reading;
  assert.deepEqual(states, ['making', 'loading', 'playing']);
});

test('読み上げの状態: 音声を作れない理由と、再生を断られた理由を伝える', async () => {
  const busy = setup();
  const first = busy.reader.read('帰るよ');
  busy.speech[0].resolve({ error: 'busy' });
  await settle();
  assert.deepEqual(busy.states, ['making', 'busy']); // 通知音の終わりを待たずに分かる
  busy.waits[0].resolve();
  await first;
  for (const [name, state] of [['NotAllowedError', 'blocked'], ['NotSupportedError', 'unplayable']]) {
    const { speech, waits, states, reader } = setup({ play: async () => { throw Object.assign(new Error(), { name }); } });
    const reading = reader.read('帰るよ');
    speech[0].resolve({ url: 'u1' });
    waits[0].resolve();
    await reading;
    assert.deepEqual(states, ['making', 'loading', state]);
  }
});

test('読み上げの状態: 途中で止めたら、そのことを伝える', async () => {
  const { speech, waits, states, reader } = setup();
  reader.stop();
  assert.deepEqual(states, []); // 読んでいないときは変えない
  reader.read('帰るよ');
  reader.stop();
  speech[0].resolve({ url: 'u1' });
  waits[0].resolve();
  await settle();
  assert.deepEqual(states, ['making', 'stopped']);
});
