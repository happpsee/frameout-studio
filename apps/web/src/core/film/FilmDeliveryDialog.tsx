import type { ImportNarration } from '../canvas/useFileImport';
import { msg } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import { downloadFile } from '../../ui/download-file';
import { desktopBridge } from '../../platform';
import type { ProjectState, UpdateProject } from '../../types';
import ArchiveDialog from '../project/ArchiveDialog';
import SubtitleExchange from './SubtitleExchange';
import Narration from './Narration';
import { editPackage } from './edit-delivery';
import { jianyingFiles } from './jianying-draft';
import { exportFileName } from './export-preferences';
import { addTranscript, speechTargets, speechWav } from './speech-media';
import { fromSrt } from './srt';
import './postproduction.css';

type Props = {
  project: ProjectState;
  update: UpdateProject;
  onClose: () => void;
  onImportNarration?: ImportNarration;
  shotId: string;
};
type Capabilities = { voices: { name: string; locale: string }[]; whisper: boolean; model: string };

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
    setStatus(msg('正在提取片段声音…', 'Extracting audio…'));
    try {
      const wav = await speechWav(selected, controller.signal);
      controller.signal.throwIfAborted();
      setStatus(msg('Whisper 正在本机转写…', 'Whisper is transcribing on this device…'));
      // The desktop bridge has one global job. Only cancel it after handing off our audio.
      controller.signal.addEventListener('abort', () => void speech.cancel().catch(() => {}), {
        once: true,
      });
      const output = await speech.transcribe(wav);
      controller.signal.throwIfAborted();
      if (!output.trim()) {
        setStatus(msg('这段音频没有识别到对白。', 'No speech detected in this clip.'));
        return;
      }
      const cues = fromSrt(output);
      update(d => addTranscript(d, selected, cues));
      setStatus(
        msg('已按实际录音时间追加字幕', 'Subtitles added at the original recording times.'),
      );
    } catch (e) {
      setStatus(
        controller.signal.aborted
          ? msg('已取消转写', 'Transcription canceled.')
          : e instanceof Error
            ? e.message
            : msg('转写失败', 'Transcription failed.'),
      );
    } finally {
      work.current = null;
      setBusy(false);
    }
  }
  if (!speech)
    return (
      <p>
        {msg(
          '桌面客户端可以使用本机 Whisper 转写音视频。',
          'Use the FRAMEOUT desktop app to transcribe locally with Whisper.',
        )}
      </p>
    );
  if (!info.whisper)
    return (
      <p>
        {msg(
          '在本机安装 whisper.cpp 的 whisper-cli 后重新打开此面板，即可选择模型并转写。',
          'Install whisper-cli from whisper.cpp and reopen this panel to choose a model.',
        )}
      </p>
    );
  if (!selected)
    return (
      <p>
        {msg(
          '请先在时间线上添加视频或音频片段。',
          'Add a video or audio clip to the timeline to transcribe it.',
        )}
      </p>
    );
  return (
    <section>
      <label>
        {msg('转写片段', 'Clip to transcribe')}
        <select disabled={busy} value={selected?.id ?? ''} onChange={e => setId(e.target.value)}>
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
        {info.model
          ? msg('更换模型 · ', 'Change model · ') + info.model
          : msg('选择 Whisper 模型', 'Choose a Whisper model')}
      </button>
      <button type="button" disabled={!info.model} onClick={() => (busy ? cancel() : void run())}>
        {busy
          ? msg('取消转写', 'Cancel transcription')
          : msg('将录音转成字幕', 'Transcribe to subtitles')}
      </button>
      <p role="status">{status}</p>
    </section>
  );
}

function useCapabilities() {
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
  return { info, refresh: () => setRevision(v => v + 1) };
}

export default function FilmDeliveryDialog({
  project,
  update,
  onClose,
  onImportNarration,
  shotId,
}: Props) {
  const [requestedTab, setTab] = useState<'edit' | 'voice' | 'subtitles'>('edit');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const tab = requestedTab === 'voice' && !onImportNarration ? 'edit' : requestedTab;
  const { info, refresh } = useCapabilities();
  async function deliver() {
    setBusy(true);
    setStatus(msg('正在打包成片素材…', 'Packaging media…'));
    try {
      const blob = await editPackage(project);
      downloadFile(
        blob,
        exportFileName(project.title).replace(/\.mp4$/, msg('-剪辑.zip', '-edit.zip')),
      );
      setStatus(msg('剪辑交接包已开始下载', 'Project ZIP download started.'));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : msg('打包失败', 'Could not package the project.'));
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
      const name = await jianying.save(
        project.title || msg('帧外成片', 'FRAMEOUT film'),
        await jianyingFiles(project),
      );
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
        <nav aria-label={msg('后期工具', 'Post-production')}>
          {(
            [
              ['edit', msg('剪辑交付', 'Editing')],
              ['voice', msg('镜头旁白', 'Narration')],
              ['subtitles', msg('字幕', 'Subtitles')],
            ] as const
          )
            .filter(([key]) => key !== 'voice' || onImportNarration)
            .map(([key, label]) => (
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
                    'Send the film to Jianying as a draft with separate tracks for video, voices, sound effects, music and subtitles.',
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
              {msg(
                '也可以用 Shotcut：解压后打开 edit.mlt，画面、音效和配乐都可以继续剪。字幕以 SRT 一同交付。',
                'For Shotcut, extract the ZIP and open edit.mlt to edit the video, sound and music. Import subtitles.srt if included.',
              )}
            </p>
            <p>
              {msg(
                '剪点按 30 fps 对齐。请在剪辑器中重新设置裁切、调色、淡入淡出和字幕样式，并复核定格。',
                'Cuts use a 30 fps timeline. Reapply crops, color grading, fades and subtitle styles in the editor, then check freeze frames.',
              )}
            </p>
            <button type="button" disabled={busy} onClick={() => void deliver()}>
              {msg('下载可编辑工程 ZIP', 'Download editable project ZIP')}
            </button>
            <p role="status">{status}</p>
          </section>
        )}
        {tab === 'voice' && onImportNarration && (
          <Narration
            project={project}
            update={update}
            importNarration={onImportNarration}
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
              refresh={refresh}
            />
          </>
        )}
      </div>
    </ArchiveDialog>
  );
}
