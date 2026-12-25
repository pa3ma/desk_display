// 読み上げる文章の語尾を、ずんだもんの口調（〜のだ／〜なのだ）にする。画面の文字には使わない。
// 辞書を持たず語尾の形だけで決めるため、文によっては不自然になる。
const TAIL = /(?:[\p{Extended_Pictographic}\u200d\ufe0f〜～~…♪♡☆★\s]|(?<=[ぁ-ん])ー|(?<=[ぁ-んァ-ヶ一-龠])[wｗ]+)+$/u;

// 「ます・ました・ません」の前の文字 → それぞれの普通の形
const MASU = 0, MASHITA = 1, MASEN = 2;
const GODAN = {
  い: ['う', 'った', 'わない'], き: ['く', 'いた', 'かない'], ぎ: ['ぐ', 'いだ', 'がない'], し: ['す', 'した', 'さない'], ち: ['つ', 'った', 'たない'],
  に: ['ぬ', 'んだ', 'なない'], び: ['ぶ', 'んだ', 'ばない'], み: ['む', 'んだ', 'まない'], り: ['る', 'った', 'らない'],
};
// 「る」を足すだけの動詞（食べます、起きます、〜ています）
const ICHIDAN = /(?:[えけげせてでねべめれ一-龠]|起き|でき|降り|借り|足り|すぎ|過ぎ|落ち|閉じ|感じ|(?:^|[てでにがはもず])い)$/;
const SURU = /(?:^|[^一-龠ろこ]|[一-龠]{2})し$/;

function plainVerb(stem, form) {
  const head = stem.slice(0, -1);
  if (form === MASEN && /あり$/.test(stem)) return `${stem.slice(0, -2)}ない`;
  if (/(?:て|んで)き$/.test(stem)) return head + ['くる', 'きた', 'こない'][form];
  if (SURU.test(stem)) return head + ['する', 'した', 'しない'][form];
  if (form === MASHITA && /[行い]き$/.test(stem)) return `${head}った`;
  if (ICHIDAN.test(stem)) return stem + ['る', 'た', 'ない'][form];
  return GODAN[stem.slice(-1)] ? head + GODAN[stem.slice(-1)][form] : stem;
}

// 「のだ」を付ける語（動詞・形容詞・過去）と、形は似ていても「なのだ」を付ける語
const PREDICATE = /(?:[るすたい]|んだ|[一-龠][うくつむぶぐぬ]|(?:もら|しま|ちゃ)う|(?:い|つ|お|と)く)$/;
const NOT_PREDICATE = /(?:また|あした|あなた|ふた|きれい|嫌い|きらい|願い|違い|祝い|[くぐ]らい|みたい|なさい|ください|ちょうだい|しゃい|はい|いっぱい|[早遅近多全良]く|[一二三四五六七八九]つ)$/;

function ending(body) {
  let s = body;
  if (/のだ$/.test(s)) return s;
  if (s.length > 1) s = s.replace(/(?<=.)(?:よね|よ|ね)$/, '').replace(/(?<=ます|ません|です|した|る|う)か$/, '');
  if (/のだ$/.test(s)) return s;
  if (/の$/.test(s)) return `${s}だ`;
  if (/.けど$/.test(s)) return `${ending(s.slice(0, -2))}けど`;

  if (/[てで]ください$/.test(s)) return `${s.slice(0, -4)}ほしいのだ`;
  if (/(?:て|んで|[急泳脱騒]いで)$/.test(s) && !/あさって$/.test(s)) return `${s}ほしいのだ`;

  if (/ございます$/.test(s)) return `${s.slice(0, -5)}なのだ`;
  if (/.まー*す$/.test(s)) return `${plainVerb(s.replace(/まー*す$/, ''), MASU)}のだ`;
  if (/.ました$/.test(s)) return `${plainVerb(s.slice(0, -3), MASHITA)}のだ`;
  if (/.ません$/.test(s)) return `${plainVerb(s.slice(0, -3), MASEN)}のだ`;
  if (/.ませんでした$/.test(s)) return `${plainVerb(s.slice(0, -6), MASEN).slice(0, -1)}かったのだ`;

  if (/でした$/.test(s)) return `${s.slice(0, -3)}だったのだ`;
  if (/です$/.test(s)) s = s.slice(0, -2);
  else if (/なんだ$/.test(s)) s = s.slice(0, -3);
  else if (/[るうくすつむたい]んだ$/.test(s)) s = s.slice(0, -2);
  else if (/(?<![ん急泳脱騒い])だ$/.test(s)) s = s.slice(0, -1);
  return s + (PREDICATE.test(s) && !NOT_PREDICATE.test(s) ? 'のだ' : 'なのだ');
}

export function toZunda(text) {
  return text.replace(/[^。！？!?\n]+/g, (sentence) => {
    const tail = sentence.match(TAIL)?.[0] ?? '';
    const body = sentence.slice(0, sentence.length - tail.length);
    return /[\p{L}\p{N}]/u.test(body) ? ending(body) + tail : sentence;
  });
}
