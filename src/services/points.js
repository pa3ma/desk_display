// 得点を中継（Apps Script）から読み、操作を送る。合計と日時は中継が決める。
// URL にはトークンが含まれるため、エラーやログに URL を出さない。
import { relayUrlFor } from './plug.js';

const isText = (v) => typeof v === 'string' && v !== '';
const isItem = (i) => Boolean(i) && isText(i.id) && isText(i.title) && Number.isInteger(i.points);
const isEntry = (h) => isItem(h) && (h.who === 0 || h.who === 1) && Number.isFinite(h.atMs);
// 目標は後から足した項目なので、更新前の中継の応答や保存データにはない
const isGoal = (g) => Boolean(g) && isText(g.title) && Number.isInteger(g.points) && g.points > 0;
const isGoals = (list) => Array.isArray(list) && list.every(isGoal);

export function isPointsData(d) {
  return Boolean(d) && Array.isArray(d.items) && d.items.every(isItem)
    && Array.isArray(d.scores) && d.scores.length === 2 && d.scores.every(Number.isInteger)
    && Array.isArray(d.history) && d.history.every(isEntry)
    && (d.goals === undefined || isGoals(d.goals));
}

export function parsePoints(json) {
  if (!json || json.ok !== true || !isPointsData(json.data)) {
    const error = new Error('得点の応答の形式が想定と違います');
    // 更新前の中継は action=points を知らない
    if (json?.error === 'bad_request' || json?.error === 'forbidden') error.code = 'outdated';
    throw error;
  }
  const { items, scores, history, goals } = json.data;
  return { canEdit: json.canEdit === true, data: { items, scores, history, ...(goals && { goals }) } };
}

export async function loadPointsData(settings, fetchFn = fetch) {
  if (!settings.relayUrl) throw new Error('中継が未接続です');
  const res = await fetchFn(relayUrlFor(settings.relayUrl, { action: 'points' }));
  if (!res.ok) throw new Error(`得点の取得に失敗しました (HTTP ${res.status})`);
  return parsePoints(await res.json());
}

// 戻り値: { ok: true, canEdit, data } か { ok: false, error }。自動では送り直さない（二重に付くのを防ぐ）
export async function sendPointsOp(settings, op, fetchFn = fetch) {
  try {
    // Content-Type を付けない（Apps Script は事前確認のリクエストに応えられないため）
    const res = await fetchFn(relayUrlFor(settings.relayUrl, { action: 'points' }), { method: 'POST', body: JSON.stringify(op) });
    if (!res.ok) return { ok: false, error: 'network' };
    const json = await res.json();
    if (typeof json?.error === 'string') return { ok: false, error: json.error };
    return { ok: true, ...parsePoints(json) };
  } catch {
    return { ok: false, error: 'network' };
  }
}
