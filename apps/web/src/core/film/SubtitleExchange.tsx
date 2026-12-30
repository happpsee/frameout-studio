import { useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { ProjectState, UpdateProject } from '../../types';
import { downloadFile } from '../../ui/download-file';
import { uid } from '../project/project';
import { exportFileName } from './export-preferences';
import { filmPlan } from './film-plan';
import { filmLength } from './sound-clips';
import { toSrt, fromSrt } from './srt';
import { placedSubtitles } from './subtitles';

type Props = { project: ProjectState; update: UpdateProject };

export default function SubtitleExchange({ project, update }: Props) {
  const file = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState('');
  async function ingest(selected: File) {
    try {
      const cues = fromSrt(await selected.text()).map(c => ({ ...c, id: uid() }));
      update(d => {
        (d.subtitles ??= []).push(...cues);
      });
      setStatus('已追加 ' + cues.length + ' 条字幕，可在时间线上调整。');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '字幕导入失败');
    }
  }
  const { shots, subtitles, skipped } = filmPlan({ ...project, music: undefined, sounds: [] });
  function save(full: boolean) {
    const srt = full
      ? toSrt(placedSubtitles(project), filmLength(project.sequence))
      : toSrt(
          subtitles,
          shots.reduce((total, shot) => total + shot.duration, 0),
        );
    if (!srt) {
      setStatus(
        full
          ? msg('时间线范围内没有字幕', 'No subtitles fall within the timeline.')
          : msg('成片范围内没有字幕', 'No subtitles fall within the playable film.'),
      );
      return;
    }
    setStatus('');
    downloadFile(
      new Blob([srt], { type: 'application/x-subrip;charset=utf-8' }),
      exportFileName(project.title).replace(/\.mp4$/, full ? '-timeline.srt' : '.srt'),
    );
  }

  return (
    <div className="fo-post-srt">
      <input
        hidden
        ref={file}
        type="file"
        accept=".srt"
        aria-label="选择 SRT 字幕"
        onChange={e => {
          const selected = e.target.files?.[0];
          e.target.value = '';
          if (selected) void ingest(selected);
        }}
      />
      <button type="button" onClick={() => file.current?.click()}>
        {msg('导入 SRT', 'Import SRT')}
      </button>
      <button type="button" disabled={!project.subtitles?.length} onClick={() => save(false)}>
        {msg('导出 SRT', 'Export SRT')}
      </button>
      {skipped > 0 && !!project.subtitles?.length && (
        <div>
          <p>
            {msg(
              `成片跳过 ${skipped} 个镜头，导出的字幕会与成片对齐。要保留这些镜头的字幕和原时间码，请导出完整时间线。`,
              `SRT follows the film, which skips ${skipped} ${skipped === 1 ? 'shot' : 'shots'}. Export the full timeline to keep the original cues and timing.`,
            )}
          </p>
          <button type="button" onClick={() => save(true)}>
            {msg('导出完整时间线 SRT', 'Export full timeline SRT')}
          </button>
        </div>
      )}
      {status && <p role="status">{status}</p>}
    </div>
  );
}
