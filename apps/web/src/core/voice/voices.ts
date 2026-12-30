// 配音 with 豆包语音: the voices a character or the narrator can have, the user's 豆包语音 key (kept
// like a provider key: in memory, and in the desktop keychain when asked), and reading a line
// aloud through the local server, which calls the service with that key.
import { accountSpeech } from '../../shell/settings/account';
import { voiceYuan, voiceFen, type TeamBilling } from '@frameout/shared';
import { msg } from '../../i18n';
import { canRememberKeys, rememberedKey, rememberKey } from '../../shell/settings/secrets';

export type VoiceGroup = 'narrator' | 'male' | 'female' | 'other';
export interface Voice {
  id: string;
  name: string;
  group: VoiceGroup;
}

const v = (group: VoiceGroup, name: string, slug: string): Voice => ({
  id: `${slug}_uranus_bigtts`,
  name,
  group,
});
/** A choice of 豆包语音合成模型 2.0 voices, enough to tell a cast apart. */
const legacy: Voice[] = [
  v('narrator', '解说小明', 'zh_male_jieshuoxiaoming'),
  v('narrator', '悬疑解说', 'zh_male_xuanyijieshuo'),
  v('narrator', '磁性解说男声', 'zh_male_cixingjieshuonan'),
  v('narrator', '流畅女声', 'zh_female_liuchangnv'),
  v('male', '云舟', 'zh_male_m191'),
  v('male', '小天', 'zh_male_taocheng'),
  v('male', '刘飞', 'zh_male_liufei'),
  v('male', '少年梓辛', 'zh_male_shaonianzixin'),
  v('male', '阳光青年', 'zh_male_yangguangqingnian'),
  v('male', '儒雅逸辰', 'zh_male_ruyayichen'),
  v('male', '高冷沉稳', 'zh_male_gaolengchenwen'),
  v('male', '傲娇霸总', 'zh_male_aojiaobazong'),
  v('male', '霸气青叔', 'zh_male_baqiqingshu'),
  v('male', '渊博小叔', 'zh_male_yuanboxiaoshu'),
  v('male', '擎苍', 'zh_male_qingcang'),
  v('male', '译制片男', 'zh_male_yizhipiannan'),
  v('female', 'Vivi', 'zh_female_vv'),
  v('female', '小何', 'zh_female_xiaohe'),
  v('female', '魅力苏菲', 'zh_female_sophie'),
  v('female', '清新女声', 'zh_female_qingxinnvsheng'),
  v('female', '邻家女孩', 'zh_female_linjianvhai'),
  v('female', '知性灿灿', 'zh_female_cancan'),
  v('female', '高冷御姐', 'zh_female_gaolengyujie'),
  v('female', '古风少御', 'zh_female_gufengshaoyu'),
  v('female', '温柔淑女', 'zh_female_wenroushunv'),
  v('female', '撒娇学妹', 'zh_female_sajiaoxuemei'),
  v('female', '温柔妈妈', 'zh_female_wenroumama'),
  v('other', '奶气萌娃', 'zh_male_naiqimengwa'),
  v('other', '儿童绘本', 'zh_female_xiaoxue'),
  v('other', '婆婆', 'zh_female_popo'),
  v('other', 'Tim（英语）', 'en_male_tim'),
  v('other', 'Dacey（英语）', 'en_female_dacey'),
];
// The 3.0 service takes only 3.0 speaker IDs. Keep existing projects on their chosen voices.
// https://docs.volcengine.com/docs/doubao-voice/voice-list-3-0-1?lang=zh
const current = (group: VoiceGroup, name: string, slug: string) =>
  v(group, name + ' 3.0', 'multi_' + slug + '_v3');
export const VOICES: Voice[] = [
  current('narrator', '悬疑解说', 'male_xuanyijieshuo'),
  current('narrator', '深夜播客', 'male_shenyeboke'),
  current('narrator', '知性女声', 'female_zhixingnv'),
  current('narrator', '心灵鸡汤', 'female_xinlingjitang'),
  current('male', '云舟', 'male_m191'),
  current('male', '小天', 'male_taocheng'),
  current('male', '悠悠君子', 'male_youyoujunzi'),
  current('male', '擎苍', 'male_qingcang'),
  current('male', '阳光青年', 'male_yangguangqingnian'),
  current('male', '儒雅逸辰', 'male_ruyayichen'),
  current('male', '译制片男', 'male_yizhipiannan'),
  current('female', '团子', 'female_tuanzi'),
  current('female', '温柔小雅', 'female_wenrouxiaoya'),
  current('female', '温柔淑女', 'female_wenroushunv'),
  current('female', '俏皮女声', 'female_qiaopinv'),
  current('female', 'TVB女声', 'female_tvbnv'),
  current('other', '儿童绘本', 'female_xiaoxue'),
  current('other', '少儿故事', 'female_shaoergushi'),
  current('other', 'Jamie', 'male_jamie'),
  current('other', 'Sarah', 'female_sarah'),
  ...legacy.map(voice => ({ ...voice, name: voice.name + ' 2.0' })),
];
export const NARRATOR_VOICE = VOICES[0].id;
export const groupLabel = (group: VoiceGroup) =>
  ({
    narrator: msg('旁白解说', 'Narration'),
    male: msg('男声', 'Male'),
    female: msg('女声', 'Female'),
    other: msg('童声、老人、英语', 'Children, elders, English'),
  })[group];
export const voiceName = (id: string) => VOICES.find(voice => voice.id === id)?.name ?? id;
export const isVoiceId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9_]{3,80}$/i.test(value);

/** Voices kept in the project, made safe to use. */
export function restoreVoices(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const voices = Object.fromEntries(
    Object.entries(raw as Record<string, unknown>)
      .filter(([speaker, voice]) => speaker.length <= 40 && isVoiceId(voice))
      .slice(0, 200),
  ) as Record<string, string>;
  return Object.keys(voices).length ? voices : undefined;
}

export function voicePrice(
  lines: { line: string; speaker: string }[],
  voices: Record<string, string> = {},
) {
  const total = lines.reduce(
    (sum, item) => sum + voiceYuan(item.line, voices[item.speaker] ?? NARRATOR_VOICE),
    0,
  );
  return total > 0 ? Math.max(0.01, total) : 0;
}

// ---- The key.

let sessionKey = '';
export const voiceKey = () => sessionKey || rememberedKey('doubao-voice');
export async function saveVoiceKey(key: string, remember: boolean) {
  sessionKey = key.trim();
  if (canRememberKeys())
    await rememberKey('doubao-voice', remember && sessionKey ? sessionKey : null);
}

// ---- Reading aloud.

/** The line read aloud in `voice`, as an MP3. */
export async function speak(
  text: string,
  voice: string,
  signal?: AbortSignal,
  markup?: number,
  teamBilling?: TeamBilling,
): Promise<Blob> {
  const key = voiceKey();
  if (!key && !markup)
    throw new Error(msg('先填豆包语音的 API Key', 'Add your Doubao Voice API key first'));
  const response = markup
    ? await accountSpeech(
        JSON.stringify({
          text,
          voice,
          account: true,
          teamBilling,
          quoted: voiceFen(text, voice, markup),
        }),
        signal,
        !!teamBilling,
      )
    : await fetch('/api/voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Frameout-Voice-Key': key },
        body: JSON.stringify({ text, voice }),
        credentials: 'omit',
        signal,
      });
  if (!response.ok) {
    const reply = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new Error(reply?.error?.message || msg('配音没有成功', 'Could not read the line'));
  }
  return new Blob([await response.arrayBuffer()], { type: 'audio/mpeg' });
}

/** The lines said in a 16 kHz mono WAV, each with when it starts and how long it runs, in seconds. */
export async function heardLines(wav: ArrayBuffer, signal?: AbortSignal) {
  const key = voiceKey();
  if (!key) throw new Error(msg('先填豆包语音的 API Key', 'Add your Doubao Voice API key first'));
  const response = await fetch('/api/voice/transcribe', {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav', 'X-Frameout-Voice-Key': key },
    body: wav,
    redirect: 'error',
    credentials: 'omit',
    signal,
  });
  const reply = (await response.json().catch(() => null)) as {
    lines?: { text: string; at: number; length: number }[];
    error?: { message?: string };
  } | null;
  if (!response.ok || !reply?.lines)
    throw new Error(reply?.error?.message || msg('识别没有成功', 'Could not recognize speech'));
  return reply.lines;
}

/** How long a clip of sound runs, in seconds. */
export async function audioSeconds(blob: Blob) {
  const context = new OfflineAudioContext(1, 1, 24000);
  return (await context.decodeAudioData(await blob.arrayBuffer())).duration;
}

let playing: HTMLAudioElement | null = null;
/** Plays a short sample of the voice; another sample stops the one before. */
export async function playSample(
  voice: string,
  text: string,
  markup?: number,
  teamBilling?: TeamBilling,
) {
  const blob = await speak(text, voice, undefined, markup, teamBilling);
  playing?.pause();
  const url = URL.createObjectURL(blob);
  playing = new Audio(url);
  playing.onended = () => URL.revokeObjectURL(url);
  await playing.play();
}
