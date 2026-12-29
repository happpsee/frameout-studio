// https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-intro?lang=zh
export const isVoice3 = (speaker: string) => speaker.endsWith('_v3_uranus_bigtts');

/** A Han character counts twice for TTS 3.0. The service counts punctuation and spaces too. */
export function billedCharacters(line: string, speaker: string) {
  const text = line.trim();
  return (
    Array.from(text).length +
    (isVoice3(speaker) ? (text.match(/\p{Script=Han}/gu)?.length ?? 0) : 0)
  );
}

/** List price in yuan, before the account service's per-call rounding or markup. */
export function voiceYuan(line: string, speaker: string) {
  return (billedCharacters(line, speaker) * (isVoice3(speaker) ? 1.5 : 3)) / 10000;
}

/** Each line is one billable request. Round it up once, to whole fen. */
export function voiceFen(text: string, speaker: string, markup: number) {
  return Math.ceil(
    (billedCharacters(text, speaker) * (isVoice3(speaker) ? 150 : 300) * markup) / 10000,
  );
}
