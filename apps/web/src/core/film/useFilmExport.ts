import { msg } from '../../i18n';
import { editorText as t } from '../editor-text';
import { useEffect, useRef, useState } from 'react';
import type { PlacedSubtitle } from './subtitle-style';
import type { Card, SoundClip } from '../../types';
import type { ExportAudio, ExportShot } from './export-video';
import {
  exportFileName,
  loadExportPreferences,
  saveExportPreferences,
  SIZES,
  type ExportQuality,
  type ExportRatio,
} from './export-preferences';

export interface FilmExportInput {
  shots: ExportShot[];
  /** Sound placed on the film, mixed into the export. */
  sounds?: { clip: SoundClip; card: Card }[];
  subtitles?: PlacedSubtitle[];
  title: string;
}

export type ExportPhase =
  | { kind: 'idle'; message?: string }
  | { kind: 'running'; progress: number }
  | { kind: 'done'; url: string; blob: Blob; bytes: number; fileName: string; sound: string }
  | { kind: 'error'; message: string };

/** What the finished message says about sound; empty when there is nothing to point out. */
export function soundNote(audio: ExportAudio, hasVideo: boolean): string {
  if (audio.kind === 'unsupported') return t('这个浏览器不能处理声音，成片没有声音。');
  if (audio.kind === 'none') return hasVideo ? t('视频片段都不带声音，成片没有声音。') : '';
  return audio.silent.length
    ? msg(
        `${audio.silent.join('、')} 的声音读不出来，这几段没有声音。`,
        `Could not read audio from ${audio.silent.join(', ')}. These clips will be silent.`,
      )
    : '';
}

export function downloadFile(href: string, fileName: string) {
  const link = document.createElement('a');
  link.href = href;
  link.download = fileName;
  link.click();
}

export function useFilmExport({ shots, sounds = [], subtitles = [], title }: FilmExportInput) {
  const controller = useRef<AbortController | null>(null);
  const url = useRef('');
  const [{ ratio, quality }, setPreferences] = useState(loadExportPreferences);
  const [phase, setPhase] = useState<ExportPhase>({ kind: 'idle' });
  const hasVideo = shots.some(shot => shot.card.kind === 'video');
  useEffect(
    () => () => {
      controller.current?.abort();
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  function choose(change: { ratio?: ExportRatio; quality?: ExportQuality }) {
    const next = { ratio, quality, ...change };
    setPreferences(next);
    saveExportPreferences(next);
  }
  async function start() {
    const current = new AbortController();
    controller.current = current;
    if (url.current) {
      URL.revokeObjectURL(url.current);
      url.current = '';
    }
    setPhase({ kind: 'running', progress: 0 });
    try {
      // Loaded on demand: the encoder library is large and only needed here.
      const { exportSequence } = await import('./export-video');
      const { blob, audio } = await exportSequence(shots, {
        sounds,
        subtitles,
        ...SIZES[ratio][quality],
        signal: current.signal,
        onProgress: progress => setPhase({ kind: 'running', progress }),
      });
      if (current.signal.aborted) return;
      url.current = URL.createObjectURL(blob);
      const fileName = exportFileName(title);
      setPhase({
        kind: 'done',
        url: url.current,
        blob,
        bytes: blob.size,
        fileName,
        sound: soundNote(audio, hasVideo),
      });
      downloadFile(url.current, fileName);
    } catch (error) {
      if (
        current.signal.aborted ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        setPhase({ kind: 'idle', message: t('已取消导出') });
        return;
      }
      setPhase({
        kind: 'error',
        message:
          error instanceof Error && error.name === 'ExportError'
            ? error.message
            : t('导出失败，请换一个清晰度或稍后重试'),
      });
    } finally {
      if (controller.current === current) controller.current = null;
    }
  }
  const cancel = () => controller.current?.abort();
  return { phase, ratio, quality, choose, start, cancel, hasVideo };
}
