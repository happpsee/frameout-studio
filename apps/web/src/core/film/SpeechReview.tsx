import { useLayoutEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { ProjectState, UpdateProject } from '../../types';
import { voiceKey } from '../voice/voices';
import {
  recognitionParts,
  samePart,
  recognizeFilm,
  type Outcome,
  type Part,
} from './recognize-lines';
import { timeLabel } from './time-label';
import './SpeechReview.css';

// Match the relay's 60 MiB cap for mono 16 kHz PCM, including the WAV header.
const fits = ({ length }: Part) => 44 + Math.ceil(length * 16000) * 2 <= 60 * 1024 * 1024;
const seconds = (n: number) => `${Number(n.toFixed(3))} ${msg('秒', 's')}`;

function result({ stopped, skipped, completed, added }: Outcome) {
  const messages = [
    stopped === 'cancelled' && msg('已停止。', 'Stopped.'),
    stopped === 'failed' &&
      msg('识别失败，未自动重试。', 'Transcription failed. No automatic retry.'),
    stopped === 'changed' && msg('片段已变化，请重新核对。', 'Clips changed. Review them again.'),
    skipped > 0 &&
      msg(`${skipped} 段没有可读取的声音。`, `Could not read audio from ${skipped} clips.`),
    !stopped && completed > 0 && !added && msg('未识别到台词。', 'No speech detected.'),
    msg(`已添加 ${added} 条字幕`, `Subtitles added: ${added}`),
    stopped && msg('已发送的请求仍可能计费。', 'Submitted requests may still incur charges.'),
  ];
  return messages.filter(Boolean).join(' ');
}

function range(start: number, length: number) {
  const at = (s: number) => {
    const ms = Math.round(s * 1000);
    return timeLabel(Math.floor(ms / 1000)) + '.' + String(ms % 1000).padStart(3, '0');
  };
  return at(start) + ' – ' + at(start + length);
}

function ClipOption({
  part,
  busy,
  checked,
  toggle,
}: {
  part: Part;
  busy: boolean;
  checked: boolean;
  toggle: () => void;
}) {
  return (
    <label>
      <input type="checkbox" checked={checked} disabled={busy || !fits(part)} onChange={toggle} />
      <span>
        <strong>
          {part.target.card.name} ·{' '}
          {part.target.id.startsWith('shot-')
            ? msg('镜头原声', 'Shot audio')
            : msg('音轨', 'Audio track')}
        </strong>
        <small>
          {msg('成片', 'Film')} {range(part.at, part.length)}
        </small>
        <small>
          {msg('素材', 'Source')} {range(part.target.from + part.offset, part.length)}
        </small>
      </span>
      <span>
        {fits(part) ? seconds(part.length) : msg('过长，请拆分', 'Too long. Split first.')}
      </span>
    </label>
  );
}

type Props = { project: ProjectState; update: UpdateProject; onClose: () => void };
export default function SpeechReview({ project, update, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const work = useRef<AbortController | null>(null);
  const [parts] = useState(() => recognitionParts(project));
  const [selected, setSelected] = useState(() => parts.map(fits));
  const [index, setIndex] = useState(-1);
  const [status, setStatus] = useState('');
  const latest = useRef(project);
  useLayoutEffect(() => {
    latest.current = project;
  }, [project]);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      work.current?.abort();
      work.current = null;
      node.close?.();
    };
  }, []);
  const approved = parts.filter((_, i) => selected[i]);
  const busy = index >= 0;
  const enabled = Boolean(voiceKey());
  const start = async () => {
    if (work.current || status || !approved.length || !voiceKey()) return;
    const controller = new AbortController();
    work.current = controller;
    const current = (part: Part) => recognitionParts(latest.current).some(c => samePart(c, part));
    try {
      const outcome = await recognizeFilm(approved, current, setIndex, controller.signal, update);
      if (work.current === controller) setStatus(result(outcome));
    } catch {
      if (work.current === controller)
        setStatus(
          msg(
            '未能添加字幕。请检查项目和计费记录，未自动重试。',
            'Could not add subtitles. Check the project and billing history. No automatic retry.',
          ),
        );
    } finally {
      if (work.current === controller) {
        work.current = null;
        setIndex(-1);
      }
    }
  };
  const cancel = () => (work.current ? work.current.abort() : onClose());
  const title = msg('识别台词', 'Transcribe speech');
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      className="fo-speech-review"
      onCancel={e => {
        e.preventDefault();
        cancel();
      }}
    >
      <div>
        <h2>{title}</h2>
        <p>
          {msg(
            '确认后，所选片段的音频会用你的个人 Key 发送给豆包语音，每段都可能计费。',
            'Selected audio will be sent to Doubao Voice with your personal key. Each clip may incur a charge.',
          )}
        </p>
        {status ? (
          <p role="status">{status}</p>
        ) : (
          <>
            {!enabled && (
              <p role="alert">
                {msg(
                  '请先在 API 设置里填写豆包语音 Key。',
                  'Add your Doubao Voice key in API settings first.',
                )}
              </p>
            )}
            {!parts.length ? (
              <p>
                {msg(
                  '没有可识别的声音。请检查素材和音量。',
                  'No eligible audio. Check your media and volume.',
                )}
              </p>
            ) : (
              <div className="fo-speech-parts">
                {parts.map((part, i) => (
                  <ClipOption
                    key={i}
                    part={part}
                    busy={busy}
                    checked={selected[i]}
                    toggle={() =>
                      setSelected(prev => prev.map((value, k) => (k === i ? !value : value)))
                    }
                  />
                ))}
              </div>
            )}
            {busy ? (
              <p role="status">
                {msg('正在识别', 'Transcribing')} {index + 1}/{approved.length} ·{' '}
                {msg(
                  '停止后，已发送的请求仍可能计费。',
                  'Submitted requests may still incur charges if stopped.',
                )}
              </p>
            ) : (
              <p>
                {msg('已选时长', 'Selected audio')} ·{' '}
                {seconds(approved.reduce((n, p) => n + p.length, 0))}
              </p>
            )}
          </>
        )}
        <footer>
          <button type="button" onClick={cancel}>
            {busy ? msg('停止识别', 'Stop') : status ? msg('完成', 'Done') : msg('取消', 'Cancel')}
          </button>
          {!busy && !status && (
            <button
              type="button"
              className="fo-speech-start"
              disabled={!approved.length || !enabled}
              onClick={() => void start()}
            >
              {msg(
                `确认识别 ${approved.length} 段`,
                `Transcribe ${approved.length} clip${approved.length === 1 ? '' : 's'}`,
              )}
            </button>
          )}
        </footer>
      </div>
    </dialog>
  );
}
