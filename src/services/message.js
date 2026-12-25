// スマホから卓上ディスプレイへの伝言。URL にはトークンが含まれるため、エラーやログに URL を出さない。
import { relayUrlFor } from './plug.js';

export const MESSAGE_KEEP_MS = 12 * 3600e3;

const isMessage = (m) => m === null || (Boolean(m) && typeof m.id === 'string' && typeof m.text === 'string'
  && Number.isFinite(m.atMs) && (m.readAtMs === null || Number.isFinite(m.readAtMs)));

export function parseMessage(json) {
  if (!json || json.ok !== true || !isMessage(json.message)) {
    const error = new Error('伝言の応答の形式が想定と違います');
    // 更新前の中継は action=message を知らない
    if (json?.error === 'bad_request' || json?.error === 'forbidden' || Array.isArray(json)) error.code = 'outdated';
    throw error;
  }
  return { canSend: json.canSend === true, message: json.message };
}

export function shouldShowMessage(view, nowMs) {
  const m = view?.message;
  return Boolean(m) && !view.canSend && m.readAtMs === null && nowMs - m.atMs < MESSAGE_KEEP_MS;
}

export async function loadMessageData(settings, fetchFn = fetch) {
  const res = await fetchFn(relayUrlFor(settings.relayUrl, { action: 'message' }));
  if (!res.ok) throw new Error(`伝言の取得に失敗しました (HTTP ${res.status})`);
  return parseMessage(await res.json());
}

export async function sendMessageOp(settings, op, fetchFn = fetch) {
  try {
    // Content-Type を付けない（事前確認のリクエストを避ける）
    const res = await fetchFn(relayUrlFor(settings.relayUrl, { action: 'message' }), { method: 'POST', body: JSON.stringify(op) });
    if (!res.ok) return { ok: false, error: 'network' };
    const json = await res.json();
    if (typeof json?.error === 'string') return { ok: false, error: json.error };
    return { ok: true, ...parseMessage(json) };
  } catch {
    return { ok: false, error: 'network' };
  }
}
