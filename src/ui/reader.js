// 伝言の読み上げ。通知音は鳴らさず、音声ができしだい1回再生する。
// この時間内に読み始められなければあきらめる（呼び出し側が通知音で知らせる）。
export const READ_LIMIT_MS = 20000;

// onState には making（音声を頼んだ）、loading（再生を始めた）、playing（音が流れ始めた）、stopped（途中で止めた）と、
// 読めなかった理由（busy / response / network / blocked / unplayable / slow）を渡す
export function createReader({ audio, makeSpeech, wait, onState = () => {} }) {
  let current = 0; // 止めたあとや次の伝言のあとに、前の音声を鳴らさないための番号
  let pending = false; // まだ音が流れていない

  return {
    stop() {
      current += 1;
      audio.pause();
      if (pending) onState('stopped');
      pending = false;
    },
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
      const { url, error } = await makeSpeech(text);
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
