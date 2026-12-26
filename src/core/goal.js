// ごほうび目標。goals は2人共通の段階 { title, points } を、点数の小さい順に並べたもの

// 戻り値: { next: 次の段階（全部届いていれば null）, left: 次までの点数, ratio: 最後の段階に対する割合, reached: 届いた段階 }
export function goalProgress(score, goals) {
  if (!goals?.length) return null;
  const next = goals.find((g) => score < g.points) ?? null;
  return {
    next,
    left: next ? next.points - score : 0,
    ratio: Math.max(0, Math.min(1, score / goals[goals.length - 1].points)),
    reached: goals.filter((g) => score >= g.points),
  };
}

// 前に見たときより上の段階に届いた人と、その段階。seen は人ごとの「届いている最高の段階の点数」（なければ0）で、次に渡す。
// 目標を設定して初めて見るときは、すでに届いている段階を記録するだけで知らせない
export function newlyReached(seen, { scores, goals }) {
  const tops = scores.map((score) => goalProgress(score, goals)?.reached.at(-1) ?? null);
  const next = tops.map((goal) => goal?.points ?? 0);
  if (!goals?.length) return { winners: [], seen: null };
  if (!Array.isArray(seen)) return { winners: [], seen: next };
  const winners = [];
  tops.forEach((goal, who) => { if (goal && goal.points > seen[who]) winners.push({ who, ...goal }); });
  return { winners, seen: next };
}
