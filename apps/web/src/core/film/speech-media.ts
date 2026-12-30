import { msg } from '../../i18n';
import type { Card, ProjectState } from '../../types';
import { readCardMedia } from '../project/project-backup';
import { uid } from '../project/project';
import { addSound, shotStarts, soundAt } from './sound-clips';
import type { PlacedSubtitle } from './subtitle-style';

export type SpeechTarget = {
  id: string;
  name: string;
  card: Card;
  from: number;
  length: number;
  at: number;
  shotId?: string;
  anchorTime?: number;
};
export function speechTargets(project: ProjectState): SpeechTarget[] {
  const starts = shotStarts(project.sequence);
  const shots = project.sequence.flatMap((shot, i) => {
    const card = project.cards.find(c => c.id === shot.cardId);
    return card?.kind === 'video' && !card.missingMedia
      ? [
          {
            id: 'shot-' + shot.id,
            name: `${msg('镜头', 'Shot')} ${i + 1} · ${card.name}`,
            card,
            from: shot.from ?? 0,
            length: shot.duration,
            at: starts.get(shot.id)!,
            shotId: shot.id,
            anchorTime: shot.from ?? 0,
          },
        ]
      : [];
  });
  return [
    ...shots,
    ...(project.sounds ?? []).flatMap(clip => {
      const card = project.cards.find(c => c.id === clip.cardId);
      return card && !card.missingMedia
        ? [
            {
              id: 'sound-' + clip.id,
              name: msg(
                `音轨 · ${card.name}（${soundAt(clip, project.sequence)} 秒）`,
                `Audio · ${card.name} (${soundAt(clip, project.sequence)} s)`,
              ),
              card,
              from: clip.from,
              length: clip.length,
              at: soundAt(clip, project.sequence),
              ...(clip.follow && { shotId: clip.follow.shotId, anchorTime: clip.follow.time }),
            },
          ]
        : [];
    }),
  ];
}

export async function speechWav(target: SpeechTarget, signal?: AbortSignal) {
  const blob = await readCardMedia(target.card, signal);
  signal?.throwIfAborted();
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
  signal?.throwIfAborted();
  const duration = Math.min(target.length, decoded.duration - target.from);
  if (!(duration > 0))
    throw new Error(msg('选中的片段没有可转写的音频', 'This clip has no audio to transcribe.'));
  const frames = Math.ceil(duration * 16000);
  if (frames * 2 + 44 > 100 * 1024 * 1024)
    throw new Error(
      msg(
        '请拆分后再转写，每段最多约 54 分钟',
        'Split the audio into clips of about 54 minutes or less.',
      ),
    );
  const context = new OfflineAudioContext(1, frames, 16000);
  const source = context.createBufferSource();
  source.buffer = decoded;
  source.connect(context.destination);
  source.start(0, target.from, duration);
  const buffer = await context.startRendering();
  signal?.throwIfAborted();
  return pcmWav(buffer.getChannelData(0));
}

export function pcmWav(samples: Float32Array) {
  const data = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(data);
  const tag = (at: number, id: string) =>
    new Uint8Array(data, at, 4).set(new TextEncoder().encode(id));
  tag(0, 'RIFF');
  view.setUint32(4, data.byteLength - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) =>
    view.setInt16(
      44 + i * 2,
      Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767)),
      true,
    ),
  );
  return data;
}

export function addTranscript(project: ProjectState, target: SpeechTarget, cues: PlacedSubtitle[]) {
  const current = speechTargets(project).find(t => t.id === target.id);
  if (
    !current ||
    current.card.id !== target.card.id ||
    current.card.mediaId !== target.card.mediaId ||
    current.card.src !== target.card.src ||
    current.from !== target.from ||
    current.length !== target.length
  )
    throw new Error(msg('原片段已修改，请重新转写', 'This clip has changed. Transcribe it again.'));
  const added = cues.flatMap(cue => {
    const start = Math.max(0, cue.at, -current.at);
    const end = Math.min(cue.at + cue.length, current.length);
    return end > start
      ? [
          {
            id: uid(),
            text: cue.text,
            at: current.at + start,
            length: end - start,
            ...(current.shotId && {
              follow: {
                shotId: current.shotId,
                time: (current.anchorTime ?? current.from) + start,
              },
            }),
          },
        ]
      : [];
  });
  (project.subtitles ??= []).push(...added);
}

export function placeNarration(
  project: ProjectState,
  cardId: string,
  duration: number,
  shotId: string,
) {
  const card = project.cards.find(c => c.id === cardId);
  const shot = project.sequence.find(s => s.id === shotId);
  if (!card || !shot)
    throw new Error(
      msg(
        '原镜头已移除，旁白保留在画布中',
        'The shot was removed. The narration is still on the canvas.',
      ),
    );
  card.duration = duration;
  card.label = msg('镜头旁白', 'Shot narration');
  project.sounds = (project.sounds ?? []).filter(s => s.follow?.shotId !== shotId || !s.narration);
  const id = addSound(project, card);
  const sound = project.sounds.find(s => s.id === id)!;
  sound.at = shotStarts(project.sequence).get(shot.id)!;
  sound.length = Math.min(duration, shot.duration);
  sound.narration = true;
  sound.follow = { shotId, time: shot.from ?? 0 };
}
