import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestSpeech } from '../src/services/speech.js';

const MP3 = 'https://audio1.tts.quest/v1/data/abc/audio.mp3/stream';
const done = { success: true, mp3StreamingUrl: MP3 };

// 応答を順に返す偽の通信。待ち時間は記録だけして進める
function service(...replies) {
  const urls = [], waits = [];
  const fetchFn = async (url) => {
    urls.push(new URL(url));
    const reply = replies[Math.min(urls.length, replies.length) - 1];
    if (reply instanceof Error) throw reply;
    return { ok: reply.success === true, json: async () => reply };
  };
  return { urls, waits, options: { fetchFn, wait: async (ms) => { waits.push(ms); } } };
}

test('読み上げ: 文章をずんだもんの声で頼み、再生用のURLを返す', async () => {
  const s = service(done);
  assert.deepEqual(await requestSpeech('あと10分で帰るよ & 牛乳', s.options), { url: MP3 });
  assert.equal(s.urls[0].origin + s.urls[0].pathname, 'https://api.tts.quest/v3/voicevox/synthesis');
  assert.equal(s.urls[0].searchParams.get('text'), 'あと10分で帰るよ & 牛乳');
  assert.equal(s.urls[0].searchParams.get('speaker'), '3');
});

test('読み上げ: 混雑中は、指定された秒数より長く待ってから頼み直す', async () => {
  const s = service({ success: false, retryAfter: 5 }, done);
  assert.deepEqual(await requestSpeech('帰るよ', s.options), { url: MP3 });
  assert.equal(s.urls.length, 2);
  assert.equal(s.waits.length, 1);
  assert.ok(s.waits[0] > 5000, String(s.waits[0]));
});

test('読み上げ: 混雑が続くときは3回であきらめる', async () => {
  const s = service({ success: false, retryAfter: 5 });
  assert.deepEqual(await requestSpeech('帰るよ', s.options), { error: 'busy' });
  assert.equal(s.urls.length, 3);
});

test('読み上げ: 30秒を超えて待つよう言われたら、待たずにあきらめる', async () => {
  const s = service({ success: false, retryAfter: 31 }, done);
  assert.deepEqual(await requestSpeech('帰るよ', s.options), { error: 'busy' });
  assert.deepEqual(s.waits, []);
});

test('読み上げ: 通信の失敗と想定外の応答を区別して返す', async () => {
  assert.deepEqual(await requestSpeech('帰るよ', service(new Error('offline')).options), { error: 'network' });
  for (const reply of [{ success: false }, { success: true }, { success: false, retryAfter: 'x' }]) {
    assert.deepEqual(await requestSpeech('帰るよ', service(reply).options), { error: 'response' });
  }
});

test('読み上げ: 音声サービス以外のURLは再生しない', async () => {
  for (const url of ['https://example.com/a.mp3', 'http://audio1.tts.quest/a.mp3', 'https://tts.quest.example.com/a.mp3', 'not a url']) {
    assert.deepEqual(await requestSpeech('帰るよ', service({ success: true, mp3StreamingUrl: url }).options), { error: 'response' });
  }
});
