// 伝言の読み上げ。通知音（約10秒）が鳴り終わり、音声もできたら1回再生する。
export const READ_DELAY_MS = 10500;

export function createReader({ audio, makeSpeech, wait }) {
  let current = 0; // 止めたあとや次の伝言のあとに、前の音声を鳴らさないための番号

  function stop() {
    current += 1;
    audio.pause();
  }

  return {
    stop,
    // 利用者のタッチ操作の中から呼ぶ。自動再生に操作が必要なブラウザで、あとから再生できるようにする
    unlock() { audio.load(); },
    async read(text) {
      const id = ++current;
      const [url] = await Promise.all([makeSpeech(text), wait(READ_DELAY_MS)]);
      if (!url || id !== current) return;
      audio.src = url;
      try { await audio.play(); } catch { /* 再生できなくても、通知音と文字で知らせてある */ }
    },
  };
}
