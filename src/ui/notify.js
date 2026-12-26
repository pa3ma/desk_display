// 通知音・音声（Web Audio）と画面の色変化。
// ブラウザは最初のタッチまで音を出せないため、unlock() が成功するまでは色変化だけで知らせる。
const PATTERNS = {
  work_end: [[660, 0], [880, 0.22], [1100, 0.44]],
  break_end: [[880, 0], [660, 0.25]],
  event: [[990, 0], [990, 0.3]],
  break_soon: [[770, 0], [770, 0.3]],
  prepare: [[660, 0], [880, 0.3]],
  depart: [[880, 0], [1100, 0.3]],
  message: [[1100, 0], [880, 0.3]],
  goal: [[523, 0], [659, 0.2], [784, 0.4], [1047, 0.6], [784, 0.9], [1047, 1.1]],
};
const TONE_SEC = 0.18;
const TONE_TAIL_SEC = 0.02;
// タイマーの終了音と予定・リマインダーの音は、確実に気付けるよう、音型を繰り返して全体でこの長さにする
const LONG_SEC = 10;
const LONG_REPEATS = 7;
// 離れた場所でも気付けるよう、通知音の音量（正弦波の振幅。1.0 が上限）
const ALARM_VOLUME = 0.95;
// 予告は本番の通知と聞き分けられるよう、控えめにする
const WARN_VOLUME = 0.4;
const LONG_KINDS = new Set(['work_end', 'break_end', 'event', 'depart']);
// 伝言は、このあとに読み上げるので短く3回だけ鳴らす
const MESSAGE_REPEATS = 3;
const MESSAGE_PERIOD_SEC = 0.8;

// タイマーの予告と終了は音声で知らせる。終了は聞き逃さないよう繰り返す
const VOICE_REPEATS = { break_soon: 1, work_end: 3, break_end: 3 };
const VOICE_GAP_SEC = 0.6;

const repeat = (pattern, times, periodSec) => Array.from({ length: times },
  (_, i) => pattern.map(([freq, offset]) => [freq, i * periodSec + offset])).flat();

// 鳴らす音の一覧 [周波数, 開始までの秒] を作る
function schedule(kind) {
  const pattern = PATTERNS[kind] ?? PATTERNS.event;
  if (kind === 'message') return repeat(pattern, MESSAGE_REPEATS, MESSAGE_PERIOD_SEC);
  if (!LONG_KINDS.has(kind)) return pattern;
  const patternSec = pattern[pattern.length - 1][1] + TONE_SEC + TONE_TAIL_SEC;
  const period = (LONG_SEC - patternSec) / (LONG_REPEATS - 1); // 最後の音型がちょうど LONG_SEC で終わる
  return repeat(pattern, LONG_REPEATS, period);
}

export function createNotifier({ audioContextFactory, flash, onStateChange = () => {}, loadVoice }) {
  let ctx = null;
  let playing = null; // 鳴っている通知の出口。切り離すと、予約済みの音もまとめて止まる
  const voices = new Map(); // 読み込み済みの音声
  const loading = new Set();

  // 読み込みに失敗した音声は、次に音を有効にするときにやり直す
  function loadVoices() {
    if (!loadVoice) return;
    for (const kind of Object.keys(VOICE_REPEATS)) {
      if (voices.has(kind) || loading.has(kind)) continue;
      loading.add(kind);
      Promise.resolve(loadVoice(kind))
        .then((data) => ctx.decodeAudioData(data))
        .then((buffer) => { voices.set(kind, buffer); })
        .catch(() => { /* 読めなければ電子音で知らせる */ })
        .finally(() => { loading.delete(kind); });
    }
  }

  function speak(buffer, offsetSec, output) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(output);
    source.start(ctx.currentTime + offsetSec);
  }

  function tone(freq, offsetSec, volume, output) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t0 = ctx.currentTime + offsetSec;
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(volume, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + TONE_SEC);
    osc.connect(gain);
    gain.connect(output);
    osc.start(t0);
    osc.stop(t0 + TONE_SEC + TONE_TAIL_SEC);
  }

  function silence() {
    if (!playing) return;
    try { playing.disconnect(); } catch { /* すでに切れている */ }
    playing = null;
  }

  return {
    // 利用者のタッチ操作の中から呼ぶ
    // 音が実際に出せる状態（running）になるまで、タッチのたびに呼んでよい
    unlock() {
      try {
        if (!ctx) {
          ctx = audioContextFactory();
          ctx.onstatechange = () => onStateChange();
        }
        if (ctx.state !== 'running') {
          const pending = ctx.resume();
          if (pending && pending.catch) pending.catch(() => {});
        }
        tone(880, 0, 0.3, ctx.destination); // 音が出ることを利用者に知らせる確認音
        loadVoices();
      } catch {
        ctx = null;
      }
    },
    isUnlocked() {
      return ctx !== null && ctx.state === 'running';
    },
    // 鳴っている通知音を止める（画面に触れたときに呼ぶ）
    silence,
    notify(kind) {
      flash(kind);
      if (!ctx) return;
      try {
        if (ctx.state !== 'running') {
          const pending = ctx.resume();
          if (pending && pending.catch) pending.catch(() => {});
        }
        silence();
        const output = ctx.createGain();
        output.connect(ctx.destination);
        playing = output;
        const buffer = voices.get(kind);
        const warn = kind === 'break_soon';
        // 予告は短い音のあとに音声。終了は音声だけ
        if (!buffer || warn) {
          const volume = warn || kind === 'prepare' ? WARN_VOLUME : ALARM_VOLUME;
          for (const [freq, offset] of schedule(kind)) tone(freq, offset, volume, output);
        }
        if (!buffer) return;
        const start = warn ? VOICE_GAP_SEC : 0;
        for (let i = 0; i < VOICE_REPEATS[kind]; i++) {
          speak(buffer, start + i * (buffer.duration + VOICE_GAP_SEC), output);
        }
      } catch { /* 音が出なくても色変化で通知済み */ }
    },
  };
}
