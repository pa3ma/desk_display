// 伝言の文章を、WEB版VOICEVOX API（非公式の外部サービス）でずんだもんの音声にする。
// 音声ファイルは CORS に対応しているか分からないため、中身は読まずに再生用の URL だけを返す。
const API = 'https://api.tts.quest/v3/voicevox/synthesis';
const SPEAKER = '3'; // ずんだもん（ノーマル）
const MAX_TRIES = 3;
const MAX_WAIT_SEC = 30;

function trustedUrl(text) {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.hostname.endsWith('.tts.quest') ? url.href : null;
  } catch {
    return null;
  }
}

// 成功は { url }、失敗は理由つきの { error: 'busy' | 'response' | 'network' }（呼び出し側は通知音だけで知らせる）
export async function requestSpeech(text, { fetchFn = fetch, wait }) {
  const api = `${API}?${new URLSearchParams({ speaker: SPEAKER, text })}`;
  try {
    for (let i = 1; i <= MAX_TRIES; i++) {
      const json = await (await fetchFn(api)).json(); // 混雑中（429）も本文に待ち時間が入っている
      const url = json?.success === true ? trustedUrl(json.mp3StreamingUrl) : null;
      if (url) return { url };
      if (typeof json?.retryAfter !== 'number') return { error: 'response' };
      if (json.retryAfter > MAX_WAIT_SEC || i === MAX_TRIES) break;
      await wait((json.retryAfter + 1) * 1000);
    }
    return { error: 'busy' };
  } catch {
    return { error: 'network' };
  }
}
