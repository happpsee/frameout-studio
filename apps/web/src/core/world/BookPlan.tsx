// 整部导入，按集分好: a whole novel or script in, a list of episodes out, each made as a project of
// this world that starts with its part of the text as a script, ready for AI 拆成镜头.
import { useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { Note } from '../../types';
import { initialConfig } from '../../shell/settings/preferences';
import ArchiveDialog from '../project/ArchiveDialog';
import { createProject } from '../project/projects';
import { NOTE_TEXT_MAX, NOTE_WIDTH } from '../canvas/notes';
import { uid } from '../project/project';
import type { ProjectWorld } from './cast';
import { paragraphsOf, planByLength, planWithDirector, type PlannedEpisode } from './book-plan';

const TARGETS = [60, 90, 120, 180];

/** How an episode begins, past its heading when it starts with the one it is named after. */
const opening = (episode: PlannedEpisode) => {
  const [first, second] = episode.text.split('\n');
  return (episode.title && first === episode.title && second ? second : first).slice(0, 60);
};

/** An episode's text as script notes, side by side; long ones in several, cut between paragraphs. */
function scriptNotes(episode: PlannedEpisode): Note[] {
  const parts: string[] = [];
  for (const line of episode.text.split('\n')) {
    const last = parts.length - 1;
    if (last >= 0 && parts[last].length + line.length + 1 <= NOTE_TEXT_MAX)
      parts[last] += '\n' + line;
    else parts.push(line.slice(0, NOTE_TEXT_MAX));
  }
  return parts.map((text, index) => ({
    id: uid(),
    x: index * (NOTE_WIDTH + 40),
    y: 0,
    kind: 'script',
    title: (parts.length > 1 ? `${episode.title} ${index + 1}` : episode.title).slice(0, 40),
    text,
  }));
}

export default function BookPlan(props: {
  worldName: string;
  /** Episodes already in the world: the new ones are numbered after them. */
  existing: number;
  world: ProjectWorld;
  /** Opens the first episode made. */
  onDone: (id: string) => void;
  onClose: () => void;
}) {
  const [source, setSource] = useState('');
  const [target, setTarget] = useState(90);
  const [plan, setPlan] = useState<PlannedEpisode[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const paragraphs = paragraphsOf(source);

  const name = (episode: PlannedEpisode, index: number) =>
    `${props.worldName} · 第 ${props.existing + index + 1} 集${episode.title ? ` ${episode.title}` : ''}`;
  const byDirector = async () => {
    setBusy(true);
    setError('');
    try {
      setPlan(await planWithDirector({ config: initialConfig(), paragraphs, target }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };
  // The episodes are made, and the first opens: its script is waiting for AI 拆成镜头.
  const make = () => {
    const made = plan!.map((episode, index) =>
      createProject(name(episode, index), props.world, undefined, scriptNotes(episode)),
    );
    props.onClose();
    props.onDone(made[0].id);
  };

  return (
    <ArchiveDialog
      title={msg('整部导入，按集分好', 'Plan a whole book by episode')}
      busy={busy}
      onClose={props.onClose}
    >
      <div className="fo-book-plan">
        {!plan ? (
          <>
            <p>
              {msg(
                '贴进整部小说或剧本，按每集的长度分好集。只在段落之间分，原文一个字都不改；每一集建成这个世界观里的一个项目，剧本已经放在画布上，点「AI 拆成镜头」就能接着做。',
                'Paste a whole novel or script and it is split into episodes of the length you choose, only between paragraphs, without changing a word.',
              )}
            </p>
            <textarea
              rows={10}
              aria-label={msg('整部小说或剧本', 'The whole novel or script')}
              placeholder={msg(
                '在这里贴进全文，或者导入 .txt 文件',
                'Paste the text, or import a .txt file',
              )}
              value={source}
              onChange={event => setSource(event.target.value)}
            />
            <div className="fo-book-plan-row">
              <button type="button" onClick={() => file.current?.click()}>
                {msg('导入 .txt', 'Import .txt')}
              </button>
              <input
                ref={file}
                type="file"
                accept=".txt,.md,text/plain"
                hidden
                onChange={event => {
                  void event.target.files?.[0]?.text().then(setSource);
                  event.target.value = '';
                }}
              />
              <label>
                {msg('每集约', 'Each about')}
                <select value={target} onChange={event => setTarget(Number(event.target.value))}>
                  {TARGETS.map(seconds => (
                    <option key={seconds} value={seconds}>
                      {seconds % 60 ? `${seconds} 秒` : `${seconds / 60} 分钟`}
                    </option>
                  ))}
                </select>
              </label>
              <span>{msg(`${paragraphs.length} 段`, `${paragraphs.length} paragraphs`)}</span>
            </div>
            <div className="fo-book-plan-row is-actions">
              <button
                type="button"
                disabled={!paragraphs.length || busy}
                onClick={() => setPlan(planByLength(paragraphs, target))}
              >
                {msg('按长度自动分（不花钱）', 'Split by length (free)')}
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={!paragraphs.length || busy}
                onClick={() => void byDirector()}
              >
                {busy
                  ? msg('导演在分集…', 'The director is planning…')
                  : msg('让导演分集，起集名', 'Let the director plan and name them')}
              </button>
            </div>
            {error && <small role="alert">{error}</small>}
          </>
        ) : (
          <>
            <p>
              {msg(
                `分成 ${plan.length} 集。看一下每集从哪里开始，没问题就建好。`,
                `${plan.length} episodes. Check where each starts, then make them.`,
              )}
            </p>
            <ol className="fo-book-plan-list">
              {plan.map((episode, index) => (
                <li key={index}>
                  <strong>{name(episode, index)}</strong>
                  <span>{msg(`约 ${episode.seconds} 秒`, `about ${episode.seconds}s`)}</span>
                  <small>{opening(episode)}</small>
                </li>
              ))}
            </ol>
            <div className="fo-book-plan-row is-actions">
              <button type="button" onClick={() => setPlan(null)}>
                {msg('重新分', 'Back')}
              </button>
              <button type="button" className="is-primary" onClick={make}>
                {msg(`建好这 ${plan.length} 集，打开第 1 集`, `Make ${plan.length} episodes`)}
              </button>
            </div>
          </>
        )}
      </div>
    </ArchiveDialog>
  );
}
