// 伝言の読み上げ。通知音（3回）が鳴り終わり、音声もできたら1回再生する。
export const READ_DELAY_MS = 2500;
// この時間内に読み始められなければあきらめる
export const READ_LIMIT_MS = 20000;

// onState には making（音声を頼んだ）、loading（再生を始めた）、playing（音が流れ始めた）、stopped（途中で止めた）と、
// 読めなかった理由（busy / response / network / blocked / unplayable / slow）を渡す
export function createReader({ audio, makeSpeech, wait, onState = () => {} }) {
  let current = 0; // 止めたあとや次の伝言のあとに、前の音声を鳴らさないための番号
  let pending = false; // まだ音が流れていない

  function stop() {
    current += 1;
    audio.pause();
    if (pending) onState('stopped');
    pending = false;
  }

  return {
    stop,
    // 画面に触れたとき。通知音を止めるために触れることがあるので、読み始める前なら読み上げは続ける
    touch() { if (!pending) stop(); },
    // 利用者のタッチ操作の中から呼ぶ。自動再生に操作が必要なブラウザで、あとから再生できるようにする
    unlock() { audio.load(); },
    async read(text) {
      const id = ++current;
      const finish = (state) => {
        if (id !== current || !pending) return;
        pending = false;
        onState(state);
      };
      pending = true;
      onState('making');
      wait(READ_LIMIT_MS).then(() => {
        if (id !== current || !pending) return;
        audio.pause();
        finish('slow');
        current += 1;
      });
      const chime = wait(READ_DELAY_MS);
      const { url, error } = await makeSpeech(text);
      if (url) await chime;
      if (id !== current) return;
      if (!url) { finish(error); return; }
      onState('loading');
      audio.src = url;
      try {
        await audio.play();
        finish('playing');
      } catch (failure) {
        finish(failure.name === 'NotAllowedError' ? 'blocked' : 'unplayable');
      }
    },
  };
}
