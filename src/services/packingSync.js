// 持ち物データを中継（Apps Script）と同期する。結果は { status, data? }。
// status: ok / off（中継URLなし）/ outdated（中継が古い）/ error（届かない）
// URL にはトークンが含まれるため、エラーやログに URL を出さない。
import { mergePacking } from '../core/packingSync.js';
import { loadPacking, prunePacking } from '../core/packing.js';
import { relayUrlFor } from './plug.js';

const BASE_KEY = 'desk.packing.base';
const LOCAL_KEY = 'desk.packing';
const TRIES = 3;

function parse(value) {
  // 端末の保存データと同じ検証を通す
  return loadPacking({ getItem: () => JSON.stringify(value) });
}

function loadBase(storage) {
  try {
    const value = JSON.parse(storage.getItem(BASE_KEY));
    return value ? parse(value) : null;
  } catch { return null; }
}

export function resetPackingBase(storage) {
  try { storage.setItem(BASE_KEY, 'null'); } catch { /* 次の同期で合わせる */ }
}

export async function syncPacking({ settings, storage, getLocal, fetchFn, nowMs }) {
  if (!settings.relayUrl) return { status: 'off' };
  const url = relayUrlFor(settings.relayUrl, { action: 'packing' });
  try {
    for (let i = 0; i < TRIES; i++) {
      const res = await fetchFn(url);
      if (!res.ok) return { status: 'error' };
      const got = await res.json();
      if (Array.isArray(got) || got?.error === 'bad_request') return { status: 'outdated' };
      if (got?.ok !== true || !Number.isInteger(got.rev)) return { status: 'error' };

      const sent = getLocal();
      const stored = loadBase(storage);
      // 一度も持ち物を触っていない端末の初期リストは、送りも混ぜもしない
      const pristine = stored === null && storage.getItem(LOCAL_KEY) === null;
      const remote = got.data === null ? null : prunePacking(parse(got.data), nowMs);
      if (pristine && remote === null) return { status: 'ok', data: sent };

      let merged;
      if (remote === null) merged = prunePacking(sent, nowMs);
      else if (pristine) merged = remote;
      else merged = mergePacking(stored && prunePacking(stored, nowMs), prunePacking(sent, nowMs), remote);

      if (JSON.stringify(merged) !== JSON.stringify(remote)) {
        // text/plain のままにする（application/json だと事前確認が飛び、Apps Script が応えられない）
        const put = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ rev: got.rev, data: merged }),
        });
        if (!put.ok) return { status: 'error' };
        const saved = await put.json();
        if (saved?.error === 'conflict') continue;
        if (saved?.ok !== true) return { status: 'error' };
      }

      // 通信している間に、この端末で加えた変更を重ねる
      const current = getLocal();
      const data = current === sent ? merged : mergePacking(sent, current, merged);
      storage.setItem(BASE_KEY, JSON.stringify(merged));
      return { status: 'ok', data };
    }
    return { status: 'error' };
  } catch {
    return { status: 'error' };
  }
}
