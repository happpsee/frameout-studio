import { accountPriceFen } from './account-price.ts';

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

export const MAX_VOICE_TEXT = 600;
const PRICE_2 = 3;
const PRICE_3 = 1.5;

/** Only publish a rate that can quote every allowed line, including all-Han 3.0 voice lines. */
export function validVoiceMarkup(markup: unknown): markup is number {
  const maxYuan = (MAX_VOICE_TEXT * Math.max(PRICE_2, 2 * PRICE_3)) / 10000;
  return typeof markup === 'number' && accountPriceFen(maxYuan, markup) !== null;
}

/** List price in yuan, before the account service's per-call rounding or markup. */
export function voiceYuan(line: string, speaker: string) {
  return (billedCharacters(line, speaker) * (isVoice3(speaker) ? PRICE_3 : PRICE_2)) / 10000;
}

/** Each line is one billable request. Round it up once, to whole fen. */
export function voiceFen(text: string, speaker: string, markup: number) {
  const yuan = voiceYuan(text, speaker);
  if (!yuan) return 0;
  return accountPriceFen(yuan, markup) ?? Number.NaN;
}
