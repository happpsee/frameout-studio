import type { ImportNarration } from '../canvas/useFileImport';
import { getLocale, msg } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { ProjectState, UpdateProject } from '../../types';
import { desktopBridge } from '../../platform';
import { placeNarration } from './speech-media';

type Props = {
  project: ProjectState;
  update: UpdateProject;
  importNarration: ImportNarration;
  shotId: string;
  voices: { name: string; locale: string }[];
};
function useNarration({ project, update, importNarration, shotId, voices }: Props) {
  const [target, setTarget] = useState(shotId || project.sequence[0]?.id || '');
  const [text, setText] = useState('');
  const [voice, setVoice] = useState('');
  const [speed, setSpeed] = useState(180);
  const [status, setStatus] = useState('');
  const [phase, setPhase] = useState<'idle' | 'working' | 'recording'>('idle');
  const [take, setTake] = useState<{ file: File; duration: number; url: string }>();
  const recorder = useRef<MediaRecorder | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const rec = recorder.current;
      if (rec?.state === 'recording') rec.stop();
      rec?.stream.getTracks().forEach(t => t.stop());
    };
  }, []);
  useEffect(
    () => () => {
      if (take) URL.revokeObjectURL(take.url);
    },
    [take],
  );
  const fail = (err: unknown) => {
    if (alive.current) {
      setStatus(
        err instanceof Error ? err.message : msg('未能读取音频', 'Could not read the audio.'),
      );
      setPhase('idle');
    }
  };
  async function preview(blob: Blob) {
    const duration = (
      await new OfflineAudioContext(1, 1, 22050).decodeAudioData(await blob.arrayBuffer())
    ).duration;
    if (!alive.current) return;
    if (!(duration > 0)) throw new Error(msg('录音为空', 'The recording is empty.'));
    const ext = blob.type.includes('wav')
      ? 'wav'
      : blob.type.includes('mp4')
        ? 'm4a'
        : blob.type.includes('ogg')
          ? 'ogg'
          : 'webm';
    setTake({
      file: new File([blob], msg('旁白', 'Narration') + '.' + ext, { type: blob.type }),
      duration,
      url: URL.createObjectURL(blob),
    });
    setPhase('idle');
    setStatus('');
  }
  async function record() {
    setPhase('working');
    setStatus('');
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      const rec = new MediaRecorder(stream);
      recorder.current = rec;
      const chunks: Blob[] = [];
      rec.ondataavailable = e => {
        if (e.data.size) chunks.push(e.data);
      };
      rec.onstop = () => {
        rec.stream.getTracks().forEach(t => t.stop());
        if (!alive.current) return;
        setPhase('working');
        void preview(new Blob(chunks, { type: rec.mimeType })).catch(fail);
      };
      rec.onerror = () => {
        rec.stream.getTracks().forEach(t => t.stop());
        fail(new Error(msg('麦克风录音失败', 'Could not record from the microphone.')));
      };
      rec.start();
      setPhase('recording');
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      fail(e);
    }
  }
  const selectedVoice =
    voices.find(v => v.name === voice)?.name ||
    voices.find(v => v.locale.split(/[-_]/)[0].toLowerCase() === getLocale().split('-')[0])?.name ||
    voices[0]?.name ||
    '';
  async function synthesize() {
    setPhase('working');
    setStatus('');
    try {
      const data = await desktopBridge()!.speech!.synthesize(text, selectedVoice, speed);
      if (alive.current) await preview(new Blob([data], { type: 'audio/wav' }));
    } catch (e) {
      fail(e);
    }
  }
  async function attach() {
    if (!take) return;
    setStatus('');
    setPhase('working');
    try {
      const id = await importNarration(take.file);
      if (!id)
        throw new Error(
          msg(
            '旁白未能保存。请检查存储后再次点击「使用此版旁白」。',
            'Could not save narration. Check storage, then select “Use this take” again.',
          ),
        );
      update(draft => placeNarration(draft, id, take.duration, target));
      if (alive.current) {
        setTake(undefined);
        setPhase('idle');
        setStatus(msg('旁白已放入镜头音轨', 'Narration added to the shot.'));
      }
    } catch (e) {
      fail(e);
    }
  }
  return {
    target,
    setTarget,
    text,
    setText,
    selectedVoice,
    setVoice,
    speed,
    setSpeed,
    phase,
    status,
    take,
    record,
    stop: () => recorder.current?.stop(),
    synthesize,
    attach,
  };
}

export default function Narration(props: Props) {
  const { project, voices } = props;
  const {
    target,
    setTarget,
    text,
    setText,
    selectedVoice,
    setVoice,
    speed,
    setSpeed,
    phase,
    status,
    take,
    record,
    stop,
    synthesize,
    attach,
  } = useNarration(props);
  if (!project.sequence.length)
    return (
      <p>
        {msg(
          '请先添加一个镜头，再录制旁白。',
          'Add a shot to the timeline before recording narration.',
        )}
      </p>
    );
  const canRecord =
    typeof MediaRecorder !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function';
  return (
    <section>
      <label>
        {msg('配音镜头', 'Shot')}
        <select
          value={target}
          onChange={e => setTarget(e.target.value)}
          disabled={phase !== 'idle'}
        >
          {project.sequence.map((s, i) => (
            <option key={s.id} value={s.id}>
              {i + 1} · {project.cards.find(c => c.id === s.cardId)?.name}
            </option>
          ))}
        </select>
      </label>
      {!canRecord && !voices.length && (
        <p>
          {msg(
            '当前环境没有可用的麦克风或系统音色。',
            'No microphone or system voice is available.',
          )}
        </p>
      )}
      {canRecord && (
        <button
          type="button"
          disabled={phase === 'working'}
          onClick={() => {
            if (phase === 'recording') stop();
            else void record();
          }}
        >
          {phase === 'recording'
            ? msg('停止录音', 'Stop recording')
            : msg('用麦克风录旁白', 'Record narration')}
        </button>
      )}
      {voices.length > 0 && (
        <>
          <label>
            {msg('解说词', 'Script')}
            <textarea
              maxLength={4000}
              rows={3}
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </label>
          <label>
            {msg('系统音色', 'System voice')}
            <select value={selectedVoice} onChange={e => setVoice(e.target.value)}>
              {voices.map(v => (
                <option key={v.name} value={v.name}>
                  {v.name} · {v.locale}
                </option>
              ))}
            </select>
          </label>
          <label>
            {msg('语速', 'Speech rate')}
            <input
              type="number"
              min={90}
              max={350}
              value={speed}
              onChange={e => setSpeed(Number(e.target.value))}
            />
          </label>
          <button
            type="button"
            disabled={!text.trim() || phase !== 'idle'}
            onClick={() => void synthesize()}
          >
            {msg('合成旁白', 'Generate narration')}
          </button>
        </>
      )}
      {take && (
        <>
          <audio aria-label={msg('试听旁白', 'Preview narration')} controls src={take.url} />
          <button
            type="button"
            disabled={phase !== 'idle' || !target}
            onClick={() => void attach()}
          >
            {msg('使用此版旁白', 'Use this take')}
          </button>
          <small>
            {msg(
              '替换这一镜的旁白，原录音保留在画布。',
              'This replaces narration for this shot. The original recording stays on the canvas.',
            )}
          </small>
        </>
      )}
      <p role="status">
        {status ||
          (phase === 'working'
            ? msg('正在处理声音…', 'Processing audio…')
            : phase === 'recording'
              ? msg('正在录音…', 'Recording…')
              : '')}
      </p>
    </section>
  );
}
