// 夕方からホームに出す「明日」のカード。明日の予定と、まだチェックしていない持ち物をまとめる。
import { isTimeText } from './reminders.js';
import { eventsByDay, jstDayStart, weekDays } from './week.js';
import { rowsFor } from './packing.js';
import { upcomingEvents } from './schedule.js';

export const TOMORROW_MAX_EVENTS = 3;

// start（'HH:MM'）から日本時間の0時までの間だけ true。空欄なら出さない
export function isTomorrowTime(nowMs, start) {
  if (!isTimeText(start)) return false;
  const [h, m] = start.split(':').map(Number);
  return nowMs - jstDayStart(nowMs) >= (h * 60 + m) * 60000;
}

// 明日にかかる予定（終日が先、あとは開始の早い順）
export function tomorrowEvents(events, nowMs) {
  const [bucket] = eventsByDay(events, [weekDays(nowMs, 2)[1]]);
  return [...bucket.allDay, ...bucket.timed];
}

const itemLabel = (row) => (row.count > 1 ? `${row.item}×${row.count}` : row.item);

// 戻り値: 出さない時間は null。それ以外は { events, more }。
// event = { id, title, startMs, endMs, allDay, started, total: 持ち物の数, left: まだの数, missing: { both, c1, c2 } }
// missing は、2人ともまだ・1人目だけまだ・2人目だけまだ の持ち物の名前
export function tomorrowCard({ events, packing, nowMs, start }) {
  if (!isTomorrowTime(nowMs, start)) return null;
  const all = tomorrowEvents(events, nowMs);
  const dayStart = weekDays(nowMs, 2)[1].startMs;
  const shown = all.slice(0, TOMORROW_MAX_EVENTS).map((e) => {
    // 今日までに始まった予定は、もう出かけたあとなので持ち物を出さない
    const started = e.startMs < dayStart;
    const rows = started ? [] : rowsFor(packing, e.id).filter((r) => r.item !== '');
    const pick = (test) => rows.filter(test).map(itemLabel);
    const missing = { both: pick((r) => !r.c1 && !r.c2), c1: pick((r) => !r.c1 && r.c2), c2: pick((r) => r.c1 && !r.c2) };
    const left = missing.both.length + missing.c1.length + missing.c2.length;
    return { id: e.id, title: e.title, startMs: e.startMs, endMs: e.endMs, allDay: e.allDay, started, total: rows.length, left, missing };
  });
  return { events: shown, more: all.length - shown.length };
}

// カードと並べて出す「次の予定」。戻り値: { events, cardFirst }
// 今日の残りがあればそれだけをカードの上に、なければ明日より後の予定をカードの下に出す（日付順に読めるように）
export function nextEvents(events, card, nowMs) {
  if (card === null) return { events: upcomingEvents(events, nowMs), cardFirst: false };
  const { startMs, endMs } = weekDays(nowMs, 2)[1];
  const today = upcomingEvents(events.filter((e) => e.startMs < startMs), nowMs);
  if (today.length > 0) return { events: today, cardFirst: false };
  return { events: upcomingEvents(events.filter((e) => e.startMs >= endMs), nowMs), cardFirst: true };
}
