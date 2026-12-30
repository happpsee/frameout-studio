import { msg } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import { downloadFile } from '../../ui/download-file';
import { desktopBridge } from '../../platform';
import type { ProjectState, UpdateProject } from '../../types';
import ArchiveDialog from '../project/ArchiveDialog';
import { uid } from '../project/project';
import Narration from './Narration';
import { editPackage } from './edit-delivery';
import { jianyingFiles } from './jianying-draft';
import { exportFileName } from './export-preferences';
import { filmLength } from './sound-clips';
import { addTranscript, speechTargets, speechWav } from './speech-media';
import { toSrt, fromSrt } from './srt';
import { placedSubtitles } from './subtitles';
import './postproduction.css';

type Props = {
  project: ProjectState;
  update: UpdateProject;
  onClose: () => void;
  onImportFiles?: (files: File[]) => Promise<string[]>;
  shotId: string;
};
type Capabilities = { voices: { name: string; locale: string }[]; whisper: boolean; model: string };

function SubtitleExchange({ project, update }: Pick<Props, 'project' | 'update'>) {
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
      <button
        type="button"
        disabled={!project.subtitles?.length}
        onClick={() => {
          const srt = toSrt(placedSubtitles(project), filmLength(project.sequence));
          if (!srt) {
            setStatus('成片范围内没有字幕');
            return;
          }
          downloadFile(
            new Blob([srt], { type: 'application/x-subrip;charset=utf-8' }),
            exportFileName(project.title).replace(/\.mp4$/, '.srt'),
          );
        }}
      >
        {msg('导出 SRT', 'Export SRT')}
      </button>
      {status && <p role="status">{status}</p>}
    </div>
  );
}

function Transcription({
  project,
  update,
  info,
  refresh,
  shotId,
}: Pick<Props, 'project' | 'update' | 'shotId'> & { info: Capabilities; refresh: () => void }) {
  const speech = desktopBridge()?.speech;
  const choices = speechTargets(project);
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const work = useRef<AbortController | null>(null);
  const selected =
    choices.find(c => c.id === id) || choices.find(c => c.shotId === shotId) || choices[0];
  function cancel() {
    work.current?.abort();
  }
  useEffect(() => cancel, []);
  async function run() {
    if (!speech || !selected || work.current) return;
    const controller = new AbortController();
    work.current = controller;
    setBusy(true);
    setStatus('正在提取片段声音…');
    try {
      const wav = await speechWav(selected, controller.signal);
      controller.signal.throwIfAborted();
      setStatus('Whisper 正在本机转写…');
      // The desktop bridge has one global job. Only cancel it after handing off our audio.
      controller.signal.addEventListener('abort', () => void speech.cancel().catch(() => {}), {
        once: true,
      });
      const output = await speech.transcribe(wav);
      controller.signal.throwIfAborted();
      if (!output.trim()) {
        setStatus('这段音频没有识别到对白。');
        return;
      }
      const cues = fromSrt(output);
      update(d => addTranscript(d, selected, cues));
      setStatus('已按实际录音时间追加字幕');
    } catch (e) {
      setStatus(
        controller.signal.aborted ? '已取消转写' : e instanceof Error ? e.message : '转写失败',
      );
    } finally {
      work.current = null;
      setBusy(false);
    }
  }
  if (!speech) return <p>桌面客户端可以使用本机 Whisper 转写音视频。</p>;
  if (!info.whisper)
    return <p>在本机安装 whisper.cpp 的 whisper-cli 后重新打开此面板，即可选择模型并转写。</p>;
  return (
    <section>
      <label>
        转写片段
        <select
          disabled={busy || !choices.length}
          value={selected?.id ?? ''}
          onChange={e => setId(e.target.value)}
        >
          {choices.map(c => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={() => void speech.chooseModel().then(refresh, e => setStatus(String(e)))}
      >
        {info.model ? '更换模型 · ' + info.model : '选择 Whisper 模型'}
      </button>
      <button
        type="button"
        disabled={!info.model || !selected}
        onClick={() => (busy ? cancel() : void run())}
      >
        {busy ? '取消转写' : '将录音转成字幕'}
      </button>
      <p role="status">{status}</p>
    </section>
  );
}

export default function FilmDeliveryDialog({
  project,
  update,
  onClose,
  onImportFiles,
  shotId,
}: Props) {
  const [tab, setTab] = useState<'edit' | 'voice' | 'subtitles'>('edit');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [info, setInfo] = useState<Capabilities>({ voices: [], whisper: false, model: '' });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    void desktopBridge()
      ?.speech?.capabilities()
      .then(
        c => {
          if (live) setInfo(c);
        },
        () => {},
      );
    return () => {
      live = false;
    };
  }, [revision]);
  async function deliver() {
    setBusy(true);
    setStatus('正在打包成片素材…');
    try {
      const blob = await editPackage(project);
      downloadFile(blob, exportFileName(project.title).replace(/\.mp4$/, '-剪辑.zip'));
      setStatus('剪辑交接包已开始下载');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '打包失败');
    } finally {
      setBusy(false);
    }
  }
  async function toJianying() {
    const jianying = desktopBridge()?.jianying;
    if (!jianying) return;
    setBusy(true);
    setStatus(msg('正在生成剪映草稿…', 'Making the Jianying draft…'));
    try {
      const name = await jianying.save(project.title || '帧外成片', await jianyingFiles(project));
      setStatus(
        name
          ? msg(
              `已放进剪映草稿「${name}」。打开剪映就能在草稿里看到它。`,
              `Saved as the Jianying draft “${name}”. Open Jianying to find it among your drafts.`,
            )
          : '',
      );
    } catch (e) {
      setStatus(
        e instanceof Error ? e.message : msg('没能生成剪映草稿', 'Could not make the draft'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <ArchiveDialog
      title={msg('声音与剪辑交付', 'Audio and editing handoff')}
      onClose={onClose}
      busy={busy}
    >
      <div className="fo-post">
        <nav aria-label="后期工具">
          {(
            [
              ['edit', '剪辑交付'],
              ['voice', '镜头旁白'],
              ['subtitles', '字幕'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              disabled={busy}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>
        {tab === 'edit' && (
          <section>
            <p>
              {desktopBridge()?.jianying
                ? msg(
                    '在剪映里收尾：一键放进剪映草稿，视频、配音、音效、配乐、字幕各在各的轨道上，剪点和音量都照成片来。',
                    'Finish in Jianying: one click puts the film into its drafts, with picture, voices, sounds, music and subtitles on their own tracks.',
                  )
                : msg(
                    '放进剪映草稿需要帧外桌面版。',
                    'Sending to Jianying needs the FRAMEOUT desktop app.',
                  )}
            </p>
            <button
              type="button"
              className="is-primary"
              disabled={busy || !desktopBridge()?.jianying}
              onClick={() => void toJianying()}
            >
              {msg('放进剪映草稿', 'Send to Jianying')}
            </button>
            <p>
              也可以用 Shotcut：解压后打开 edit.mlt，画面、音效和配乐都可以继续剪。字幕以 SRT
              一同交付。
            </p>
            <p>
              剪点按 30 fps 对齐。请在剪辑器中重新设置裁切、调色、淡入淡出和字幕样式，并复核定格。
            </p>
            <button type="button" disabled={busy} onClick={() => void deliver()}>
              {msg('下载可编辑工程 ZIP', 'Download editable project ZIP')}
            </button>
            <p role="status">{status}</p>
          </section>
        )}
        {tab === 'voice' && onImportFiles && (
          <Narration
            project={project}
            update={update}
            importFiles={onImportFiles}
            shotId={shotId}
            voices={info.voices}
          />
        )}
        {tab === 'subtitles' && (
          <>
            <SubtitleExchange project={project} update={update} />
            <Transcription
              project={project}
              update={update}
              shotId={shotId}
              info={info}
              refresh={() => setRevision(v => v + 1)}
            />
          </>
        )}
      </div>
    </ArchiveDialog>
  );
}
