import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowMessage, loadMessageData, sendMessageOp, MESSAGE_KEEP_MS } from '../src/services/message.js';

const NOW = Date.parse('2026-11-12T14:05:00+09:00');
const msg = { id: 'm1', text: '帰るよ', atMs: NOW, readAtMs: null };
const settings = { relayUrl: 'https://script.google.com/x/exec?token=t' };
const reply = (body) => async () => ({ ok: true, json: async () => body });

test('未読で12時間以内の伝言を、受ける端末にだけ出す', () => {
  const view = { canSend: false, message: msg };
  assert.equal(shouldShowMessage(view, NOW + 60000), true);
  assert.equal(shouldShowMessage({ canSend: true, message: msg }, NOW), false);
  assert.equal(shouldShowMessage({ canSend: false, message: { ...msg, readAtMs: NOW } }, NOW), false);
  assert.equal(shouldShowMessage(view, NOW + MESSAGE_KEEP_MS), false);
  assert.equal(shouldShowMessage({ canSend: false, message: null }, NOW), false);
  assert.equal(shouldShowMessage(null, NOW), false);
});

test('読み込み: 正しい応答は返し、古い中継は outdated', async () => {
  assert.deepEqual(await loadMessageData(settings, reply({ ok: true, canSend: true, message: msg })), { canSend: true, message: msg });
  await assert.rejects(loadMessageData(settings, reply({ error: 'bad_request' })), (e) => e.code === 'outdated');
  await assert.rejects(loadMessageData(settings, reply({ ok: true, message: { id: 1 } })));
});

test('送信: action=message へ POST し、失敗は ok:false', async () => {
  let seen;
  const out = await sendMessageOp(settings, { op: 'send', text: '帰るよ' }, async (url, options) => {
    seen = { url, options };
    return { ok: true, json: async () => ({ ok: true, canSend: true, message: msg }) };
  });
  assert.equal(out.ok, true);
  assert.match(seen.url, /action=message/);
  assert.equal(seen.options.method, 'POST');
  assert.deepEqual(await sendMessageOp(settings, { op: 'read', id: 'm1' }, async () => { throw new Error('x'); }), { ok: false, error: 'network' });
});
