// 出発の声かけ。予定の前に「準備」と「出発」の2段階で知らせる。
import { dueNotifications, notifiedKey } from './schedule.js';

const MIN = 60000;

// 戻り値: [{ stage: 'prepare'|'depart', events, keys }]。keys は通知済みの記録に足す
export function dueDepartures(events, nowMs, { prepareMin, departMin }, notified) {
  const out = [];
  const depart = dueNotifications(events, nowMs, departMin * MIN, notified);
  if (depart.length > 0) out.push({ stage: 'depart', events: depart, keys: depart.map(notifiedKey) });

  // 末尾の「@開始時刻」は残し、古い記録の掃除がそのまま効くようにする
  const key = (e) => `prep:${notifiedKey(e)}`;
  const prepare = prepareMin > departMin
    ? events.filter((e) => !e.allDay && e.startMs - prepareMin * MIN <= nowMs
      && nowMs < e.startMs - departMin * MIN && !notified.has(key(e)))
    : [];
  if (prepare.length > 0) out.push({ stage: 'prepare', events: prepare, keys: prepare.map(key) });
  return out;
}
