import { useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { ProjectState, UpdateProject } from '../../types';
import { downloadFile } from '../../ui/download-file';
import { uid } from '../project/project';
import { exportFileName } from './export-preferences';
import { filmPlan } from './film-plan';
import { filmLength } from './sound-clips';
import { decodeSrt, toSrt, fromSrt } from './srt';
import { placedSubtitles } from './subtitles';

type Props = { project: ProjectState; update: UpdateProject };

export default function SubtitleExchange({ project, update }: Props) {
  const file = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState('');
  const [reading, setReading] = useState(false);
  async function ingest(selected: File) {
    if (reading) return;
    setReading(true);
    setStatus('');
    try {
      const data = await selected.arrayBuffer();
      if (!file.current) return;
      const cues = fromSrt(decodeSrt(data)).map(c => ({ ...c, id: uid() }));
      update(d => {
        const track = (d.subtitles ??= []);
        for (const cue of cues) track.push(cue);
      });
      setStatus(
        msg(
          `已追加 ${cues.length} 条字幕，可在时间线上调整。`,
          `Added ${cues.length} ${cues.length === 1 ? 'cue' : 'cues'}. Adjust timing on the timeline.`,
        ),
      );
    } catch (e) {
      if (file.current)
        setStatus(
          e instanceof Error ? e.message : msg('字幕导入失败', 'Could not import subtitles.'),
        );
    } finally {
      if (file.current) setReading(false);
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
        aria-label={msg('选择 SRT 字幕', 'Choose SRT file')}
        disabled={reading}
        onChange={e => {
          const selected = e.target.files?.[0];
          e.target.value = '';
          if (selected) void ingest(selected);
        }}
      />
      <button type="button" disabled={reading} onClick={() => file.current?.click()}>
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
