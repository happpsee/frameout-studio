// 助手: hand it a script, a novel chapter or a Word file, and it walks the project to a film. Each
// step shows how far it has got; where the user must decide (how finely to cut, whether to spend)
// it asks with buttons. The work itself is done by the studio's own tools, the same as by hand.
import { useRef, useState, type ReactNode } from 'react';
import { msg } from '../../i18n';
import type { AIConfig, ProjectState, UpdateProject } from '../../types';
import { scriptNotes } from '../canvas/notes';
import { paragraphsOf, paragraphSeconds } from '../world/book-plan';
import { DENSITIES, densityLabel, type Density } from '../storyboard/breakdown-ai';
import { useWorldLibrary } from '../world/useWorldLibrary';
import { assistantSteps, type AssistantStep, type StepKey } from './assistant-steps';
import { documentText, isDocument } from './read-document';
import CastSheets from './CastSheets';
import './assistant.css';

type Props = {
  project: ProjectState;
  update: UpdateProject;
  config: AIConfig;
  /** The director's chat model. */
  model: string;
  storyboard: {
    reading: string | null;
    run: (noteId: string, density: Density) => void;
    /** The 认人 sheet, while the shots wait to be confirmed. */
    dialog: ReactNode;
  };
  /** The bar that walks shots to the film: pictures, videos, the film, lines. */
  bar: ReactNode;
  importFiles: (files: File[]) => Promise<string[]>;
  /** Where on the canvas a new script goes: in view. */
  place: () => { x: number; y: number };
  toast: (message: string) => void;
  onExport: () => void;
  onClose: () => void;
};

/** About how long a text plays, as words for the user. */
const length = (text: string) => {
  const seconds = paragraphsOf(text).reduce((sum, line) => sum + paragraphSeconds(line), 0);
  return seconds < 90 ? `${seconds} 秒` : `${Math.round(seconds / 60)} 分钟`;
};

function Intake(props: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  async function take(files: File[]) {
    setError('');
    const media = files.filter(item => !isDocument(item));
    if (media.length) {
      await props.importFiles(media);
      props.toast(msg(`${media.length} 个素材放到了画布上`, `${media.length} files on the canvas`));
    }
    for (const item of files.filter(isDocument))
      try {
        const read = (await documentText(item)).trim();
        setText(current => (current ? `${current}\n${read}` : read));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
  }
  const start = () => {
    const source = text.trim();
    const title = source.match(/^.{1,16}/u)?.[0] ?? msg('剧本', 'Script');
    const point = props.place();
    try {
      props.update(draft => {
        const notes = scriptNotes(title, source, point, draft.notes?.length);
        (draft.notes ??= []).push(...notes);
      });
      setError('');
      setText('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };
  return (
    <div
      className="fo-assistant-intake"
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        void take([...event.dataTransfer.files]);
      }}
    >
      <p>
        {msg(
          '把剧本、小说片段交给我：贴进来，或者导入 .txt、Word、PDF 文件。图片和音视频会放到画布上当素材。',
          'Give me a script or a story: paste it, or import a text, Word or PDF file. Pictures and media go on the canvas.',
        )}
      </p>
      <textarea
        rows={7}
        aria-label={msg('剧本或小说', 'Script or story')}
        placeholder={msg('贴进剧本或小说…', 'Paste a script or story…')}
        value={text}
        onChange={event => setText(event.target.value)}
      />
      <div className="fo-assistant-row">
        <button type="button" onClick={() => file.current?.click()}>
          {msg('导入文件', 'Import files')}
        </button>
        <input
          ref={file}
          type="file"
          multiple
          hidden
          accept=".txt,.md,.docx,.doc,.pdf,text/plain,image/*,video/*,audio/*"
          onChange={event => {
            void take([...(event.target.files ?? [])]);
            event.target.value = '';
          }}
        />
        {text.trim() && <span>{msg(`约 ${length(text)}`, `about ${length(text)}`)}</span>}
        <button type="button" className="is-primary" disabled={!text.trim()} onClick={start}>
          {msg('放进画布，下一步拆镜头', 'Put it on the canvas')}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

/** How finely to cut the script that has no shots yet: the user decides. */
function Shots(props: Props) {
  const scripts = (props.project.notes ?? []).filter(
    note => note.kind === 'script' && note.text.trim(),
  );
  const note = scripts[scripts.length - 1];
  if (props.storyboard.reading)
    return <p role="status">{msg('导演在读剧本，拆成镜头…', 'The director is cutting shots…')}</p>;
  if (props.storyboard.dialog)
    return (
      <p role="status">{msg('拆好了，在上方确认一下镜头和人物。', 'Confirm the shots above.')}</p>
    );
  if (!note) return null;
  return (
    <div className="fo-assistant-choice">
      <p>
        {msg(
          `「${note.title}」约 ${length(note.text)}，要拆多细？拆完会先让你认一下人物。`,
          `How finely should “${note.title}” be cut?`,
        )}
      </p>
      <div className="fo-assistant-row">
        {DENSITIES.map(density => (
          <button
            key={density}
            type="button"
            className={density === 'normal' ? 'is-primary' : undefined}
            onClick={() => props.storyboard.run(note.id, density)}
          >
            {densityLabel(density)}
          </button>
        ))}
      </div>
    </div>
  );
}

function Step({ step }: { step: AssistantStep }) {
  return (
    <li className={`is-${step.state}`}>
      <span aria-hidden>{step.state === 'done' ? '✓' : step.state === 'now' ? '●' : '○'}</span>
      {step.label}
      {step.total > 0 && <small>{`${step.done}/${step.total}`}</small>}
    </li>
  );
}

export default function AssistantPanel(props: Props) {
  const library = useWorldLibrary();
  const [skipped, setSkipped] = useState<StepKey[]>([]);
  const steps = assistantSteps(props.project, library, skipped);
  const now = steps.find(step => step.state === 'now');
  const skip = (key: StepKey) => setSkipped(current => [...current, key]);
  return (
    <aside className="fo-assistant" aria-label={msg('助手', 'Assistant')}>
      <header>
        <strong>{msg('助手', 'Assistant')}</strong>
        <button type="button" aria-label={msg('关闭', 'Close')} onClick={props.onClose}>
          ×
        </button>
      </header>
      <ol className="fo-assistant-steps">
        {steps.map(step => (
          <Step key={step.key} step={step} />
        ))}
      </ol>
      <section>
        {now?.key === 'script' && <Intake {...props} />}
        {now?.key === 'shots' && <Shots {...props} />}
        {now?.key === 'cast' && library && (
          <CastSheets
            project={props.project}
            library={library}
            config={props.config}
            model={props.model}
            onSkip={() => skip('cast')}
          />
        )}
        {now && ['pictures', 'videos', 'film', 'lines'].includes(now.key) && props.bar}
        {now?.key === 'lines' && (
          <button type="button" onClick={() => skip('lines')}>
            {msg('先不加字幕和配音', 'Skip subtitles and voices')}
          </button>
        )}
        {!now && (
          <div className="fo-assistant-choice">
            <p>{msg('成片做好了。', 'The film is ready.')}</p>
            <button type="button" className="is-primary" onClick={props.onExport}>
              {msg('导出成片', 'Export the film')}
            </button>
          </div>
        )}
      </section>
    </aside>
  );
}
