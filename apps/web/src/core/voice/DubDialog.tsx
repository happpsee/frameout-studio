// 给台词配音: the film's lines, grouped by who says them. The user hears and picks each speaker's
// voice, sees what it costs, and the lines are read one after another and laid under their shots.
// Picked voices are kept (with the character in the world library, or in the project), so the
// next lines, and the next episode, sound the same.
import { voiceFen, type TeamBilling } from '@frameout/shared';
import { useVoicePayment } from './useVoicePayment';
import { useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { msg } from '../../i18n';
import type { ProjectState, UpdateProject } from '../../types';
import Icon from '../../ui/Icon';
import { CARD_HEIGHT } from '../canvas/canvas-camera';
import { freeSpot } from '../canvas/canvas-layout';
import { formatYuan } from '../generation/pricing';
import { useWorldLibrary } from '../world/useWorldLibrary';
import { attempt, updateAsset } from '../world/world-library';
import { characterOf, linesToDub, placeLine, startingVoices } from './line-dub';
import { audioSeconds, speak, voiceKey, voicePrice } from './voices';
import { VoiceKeyField, VoicePicker } from './VoiceParts';

type Props = {
  project: ProjectState;
  projectRef: RefObject<ProjectState>;
  update: UpdateProject;
  importFiles: (files: File[], point?: { x: number; y: number }) => Promise<string[]>;
  onClose: () => void;
};

function useDubbing(
  props: Props,
  voices: Record<string, string>,
  markup?: number,
  teamBilling?: TeamBilling,
) {
  const library = useWorldLibrary();
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState('');
  const stop = useRef<AbortController | null>(null);
  /** Keeps each speaker's voice where it will be found next time. */
  function keepVoices() {
    const project = props.projectRef.current;
    const loose: Record<string, string> = {};
    for (const [speaker, voice] of Object.entries(voices)) {
      const asset = characterOf(speaker, project.world, library);
      if (asset) {
        if (asset.voice !== voice) attempt(updateAsset(asset.id, { voice }));
      } else if (project.voices?.[speaker] !== voice) loose[speaker] = voice;
    }
    if (Object.keys(loose).length)
      props.update(draft => void (draft.voices = { ...draft.voices, ...loose }));
  }
  async function run() {
    if (stop.current) return;
    keepVoices();
    const lines = linesToDub(props.projectRef.current);
    const controller = new AbortController();
    stop.current = controller;
    setError('');
    setDone(0);
    try {
      for (const [index, item] of lines.entries()) {
        const blob = await speak(
          item.line,
          voices[item.speaker],
          controller.signal,
          markup,
          teamBilling,
        );
        const seconds = await audioSeconds(blob);
        const cards = props.projectRef.current.cards;
        const video = cards.find(card => card.id === item.shot.cardId);
        const spot = video && freeSpot(cards, { x: video.x, y: video.y + CARD_HEIGHT + 30 });
        const file = new File([blob], `${item.speaker} · ${item.line.slice(0, 12)}.mp3`, {
          type: 'audio/mpeg',
        });
        const [id] = await props.importFiles([file], spot);
        if (controller.signal.aborted) return;
        if (id) props.update(draft => placeLine(draft, id, seconds, item.shot.id));
        setDone(index + 1);
      }
      props.onClose();
    } catch (caught) {
      if (!controller.signal.aborted)
        setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      stop.current = null;
    }
  }
  const cancel = () => {
    stop.current?.abort();
    props.onClose();
  };
  return { run, done, error, cancel };
}

export default function DubDialog(props: Props) {
  const library = useWorldLibrary();
  // The lines as they were when the sheet opened; each read one drops out of the project's list.
  const [lines] = useState(() => linesToDub(props.project));
  const speakers = useMemo(() => {
    const by = new Map<string, { count: number; sample: string }>();
    for (const item of lines) {
      const known = by.get(item.speaker);
      by.set(item.speaker, { count: (known?.count ?? 0) + 1, sample: known?.sample ?? item.line });
    }
    return [...by.entries()];
  }, [lines]);
  const [voices, setVoices] = useState(() =>
    startingVoices(
      speakers.map(([speaker]) => speaker),
      props.project,
      library,
    ),
  );
  const [hasKey, setHasKey] = useState(() => Boolean(voiceKey()));
  const { account, markup, problem, teamBilling } = useVoicePayment();
  const dubbing = useDubbing(props, voices, markup, teamBilling);
  const remaining = linesToDub(props.project);
  const amount = markup
    ? remaining.reduce((sum, item) => sum + voiceFen(item.line, voices[item.speaker], markup), 0) /
      100
    : voicePrice(remaining, voices);

  const working = dubbing.done !== null && !dubbing.error;
  // Over the whole studio, not inside the bar that opened it.
  return createPortal(
    <div className="fo-breakdown" role="dialog" aria-label={msg('给台词配音', 'Voice the lines')}>
      <header>
        <strong>{msg(`给 ${lines.length} 句台词配音`, `Voice ${lines.length} lines`)}</strong>
        <button type="button" aria-label={msg('关闭', 'Close')} onClick={dubbing.cancel}>
          <Icon name="x" />
        </button>
      </header>
      <p>
        {msg(
          '每个角色一个声音，记在角色身上，以后每个镜头、每一集都用同一个。配音放在镜头下面，跟着镜头走；说话这几秒代替视频原声，字幕也对齐到配音。',
          'Each character keeps one voice, in every shot and episode. Each line sits under its shot and moves with it, in place of the video’s own sound while it is spoken; its subtitle lines up.',
        )}
      </p>
      {account && (
        <small>
          {teamBilling && msg('团队钱包 · ', 'Team wallet · ')}
          {problem ||
            msg(
              '帧外账号按句计费，试听另计。停止后已提交的台词仍可能扣费。',
              'Account billing is per line. Samples cost extra. Submitted lines may still be charged after stopping.',
            )}
        </small>
      )}
      {!account && !hasKey && <VoiceKeyField onSaved={() => setHasKey(Boolean(voiceKey()))} />}
      <ul>
        {speakers.map(([speaker, { count, sample }]) => (
          <li key={speaker} className="fo-dub-speaker">
            <span>{speaker}</span>
            <VoicePicker
              disabled={working}
              label={msg(`${speaker}的声音`, `${speaker}’s voice`)}
              value={voices[speaker]}
              sample={sample}
              onChange={voice => setVoices(current => ({ ...current, [speaker]: voice }))}
            />
            <small>{msg(`${count} 句`, `${count} lines`)}</small>
          </li>
        ))}
      </ul>
      {dubbing.error && <small role="alert">{dubbing.error}</small>}
      <footer>
        <button type="button" onClick={dubbing.cancel}>
          {working ? msg('停止', 'Stop') : msg('取消', 'Cancel')}
        </button>
        <button
          type="button"
          className="fo-breakdown-confirm"
          disabled={(account ? !markup : !hasKey) || working || !remaining.length}
          onClick={() => void dubbing.run()}
        >
          {working
            ? msg(
                `正在配音 ${dubbing.done}/${lines.length}`,
                `Voicing ${dubbing.done}/${lines.length}`,
              )
            : msg(`开始配音 ≈${formatYuan(amount)}`, `Voice them ≈${formatYuan(amount)}`)}
        </button>
      </footer>
    </div>,
    document.body,
  );
}
