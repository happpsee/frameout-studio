// The bar over the canvas that walks a storyboard to the film, one step at a time: generate the
// shots' pictures, have the director turn them into videos, put the videos in the film in shot
// order. Each step says what it costs first; while one runs, how far it has got and a way to stop.
import { useState, type RefObject } from 'react';
import { shotText } from './shot-directions';
import { msg } from '../../i18n';
import type { AIConfig, Card, ProjectState, UpdateProject } from '../../types';
import { referenceCards, supportsReferences } from '../generation/consistency';
import { formatYuan, quote } from '../generation/pricing';
import type { useWorkflow } from '../generation/useWorkflow';
import { PLANNED_SHOTS } from '../generation/workflow';
import { modelSeconds } from '../production/BoardEditor';
import { castInText, pictureRoom, planPictures } from '../world/cast';
import { useWorldLibrary } from '../world/useWorldLibrary';
import { waitingShots } from './shot-cards';
import { addLineSubtitles, linesWithoutSubtitles } from './shot-subtitles';
import { shotsForVideo, videoPlan, writeVideoPrompts } from './shot-videos';
import { PROVIDER_CAPABILITIES } from '@frameout/shared';
import DubDialog from '../voice/DubDialog';
import { linesToDub } from '../voice/line-dub';
import { voicePrice } from '../voice/voices';
import { sourced } from '../../shell/settings/account';

type Library = ReturnType<typeof useWorldLibrary>;
type Props = {
  project: ProjectState;
  projectRef: RefObject<ProjectState>;
  importFiles: (files: File[], point?: { x: number; y: number }) => Promise<string[]>;
  update: UpdateProject;
  config: AIConfig;
  /** The director's chat model. */
  model: string;
  workflow: ReturnType<typeof useWorkflow>;
  busy: boolean;
  onClear: (ids: string[]) => void;
  addToSequence: (ids: string[]) => void;
  toast: (message: string) => void;
};

/** What generating these pictures would cost, each with the sheet pictures its names bring in. */
function picturesPrice(shots: Card[], project: ProjectState, config: AIConfig, library: Library) {
  const base = supportsReferences(config.provider) ? referenceCards(project).length : 0;
  const room = pictureRoom({
    provider: config.provider,
    imageModel: config.imageModel,
    video: false,
    base,
  });
  let total = 0;
  for (const shot of shots) {
    const description = shotText(shot.prompt ?? '', shot.storyboard, 'image');
    const hits = library ? castInText(description, project.world, library) : [];
    const each = quote(config, 'image', base + planPictures(hits, room).picked.length);
    if (each === null) return null;
    total += each;
  }
  return total;
}

function videosPrice(shots: Card[], config: AIConfig) {
  let total = 0;
  for (const shot of shots) {
    const duration = modelSeconds(shot.storyboard!.seconds, config);
    const each = quote({ ...config, duration }, 'video');
    if (each === null) return null;
    total += each;
  }
  return total;
}

const cost = (yuan: number | null) => (yuan === null ? '' : ` ≈${formatYuan(yuan)}`);

/** Shot videos that are finished and not yet in the film, in shot order. */
function videosForFilm(project: ProjectState) {
  const used = new Set(project.sequence.map(shot => shot.cardId));
  const byId = new Map(project.cards.map(card => [card.id, card]));
  // One video per shot: the latest take.
  const latest = new Map<string, Card>();
  for (const card of project.cards)
    if (card.kind === 'video' && byId.get(card.sourceId ?? '')?.storyboard && !card.missingMedia)
      latest.set(card.sourceId!, card);
  const shots = new Set(project.sequence.map(shot => byId.get(shot.cardId)?.sourceId));
  return [...latest.values()]
    .filter(card => !used.has(card.id) && !shots.has(card.sourceId))
    .sort((a, b) => {
      const one = byId.get(a.sourceId!)!;
      const two = byId.get(b.sourceId!)!;
      return one.y - two.y || one.x - two.x;
    });
}

function Running({ props }: { props: Props }) {
  const steps = props.project.workflow?.steps ?? [];
  const done = steps.filter(step => step.status === 'succeeded').length;
  const videos = steps.some(step => step.mode === 'video');
  return (
    <div className="fo-shot-bar" role="status">
      <span>
        <strong>
          {videos
            ? msg('正在生成镜头视频', 'Making shot videos')
            : msg('正在生成分镜图', 'Generating storyboard')}
        </strong>{' '}
        {done}/{steps.length}
      </span>
      <button type="button" onClick={props.workflow.pause}>
        {msg('暂停', 'Pause')}
      </button>
    </div>
  );
}

function Pictures({
  props,
  waiting,
  library,
}: {
  props: Props;
  waiting: Card[];
  library: Library;
}) {
  const batch = waiting.slice(0, PLANNED_SHOTS);
  const seconds = waiting.reduce((sum, card) => sum + (card.storyboard?.seconds ?? 0), 0);
  function generate() {
    try {
      props.workflow.plan(
        batch
          .map(card =>
            shotText(card.prompt ?? '', card.storyboard, 'image')
              .replace(/\s+/g, ' ')
              .trim(),
          )
          .join('\n'),
        false,
        undefined,
        batch.map(card => ({ duration: card.storyboard!.seconds, replace: card.id })),
      );
      void props.workflow.start();
    } catch (error) {
      props.toast(error instanceof Error ? error.message : msg('没能开始', 'Could not start'));
    }
  }
  return (
    <div className="fo-shot-bar" role="status">
      <span>
        <strong>
          {msg(`${waiting.length} 个镜头待生成`, `${waiting.length} shots to generate`)}
        </strong>
        <span className="fo-shot-bar-faint">
          {msg(
            ` · 共 ${seconds} 秒 · 点镜头卡可以改描述`,
            ` · ${seconds}s · click a shot to edit it`,
          )}
        </span>
      </span>
      <button type="button" onClick={() => props.onClear(waiting.map(card => card.id))}>
        {msg('撤销拆分', 'Remove these shots')}
      </button>
      <button type="button" className="fo-shot-bar-go" disabled={props.busy} onClick={generate}>
        {msg(`生成 ${batch.length} 张分镜图`, `Generate ${batch.length} frames`)}
        {cost(picturesPrice(batch, props.project, props.config, library))}
      </button>
    </div>
  );
}

function Videos({ props, shots, library }: { props: Props; shots: Card[]; library: Library }) {
  const [writing, setWriting] = useState(false);
  const batch = shots.slice(0, PLANNED_SHOTS);
  async function generate() {
    setWriting(true);
    try {
      const prompts = await writeVideoPrompts({
        config: props.config,
        model: props.model,
        shots: batch,
        world: props.project.world,
        library,
      });
      props.update(draft => {
        draft.workflow = videoPlan(batch, prompts, props.config);
      }, false);
      await props.workflow.start();
    } catch (error) {
      props.toast(error instanceof Error ? error.message : msg('没能开始', 'Could not start'));
    } finally {
      setWriting(false);
    }
  }
  return (
    <div className="fo-shot-bar" role="status">
      <span>
        <strong>
          {msg(`${shots.length} 张分镜图可以变成视频`, `${shots.length} frames ready for video`)}
        </strong>
        <span className="fo-shot-bar-faint">
          {batch.some(card => !card.storyboard?.manual)
            ? msg(
                ' · 导演根据镜头设置写提示词，手写镜头保留原文',
                ' · the director uses shot settings and keeps manual prompts unchanged',
              )
            : msg(' · 使用手写提示词', ' · using manual prompts')}
        </span>
      </span>
      <button
        type="button"
        className="fo-shot-bar-go"
        disabled={props.busy || writing}
        onClick={() => void generate()}
      >
        {writing
          ? msg('导演在写…', 'The director is writing…')
          : msg(`全部变成视频`, `Make all videos`) + cost(videosPrice(batch, props.config))}
      </button>
    </div>
  );
}

export default function ShotBar(props: Props) {
  const library = useWorldLibrary();
  const { project } = props;
  if (props.workflow.running) {
    const steps = project.workflow?.steps ?? [];
    const byId = new Map(project.cards.map(card => [card.id, card]));
    const shotPlan = steps.some(
      step => step.replace || step.inputs?.some(input => byId.get(input.id)?.storyboard),
    );
    return shotPlan ? <Running props={props} /> : null;
  }
  const waiting = waitingShots(project.cards);
  if (waiting.length) return <Pictures props={props} waiting={waiting} library={library} />;
  const ready = PROVIDER_CAPABILITIES[sourced(props.config, 'video').provider].video
    ? shotsForVideo(project.cards)
    : [];
  if (ready.length) return <Videos props={props} shots={ready} library={library} />;
  const videos = videosForFilm(project);
  if (videos.length)
    return (
      <div className="fo-shot-bar" role="status">
        <strong>
          {msg(
            `${videos.length} 段镜头视频还没进成片`,
            `${videos.length} shot videos not in the film`,
          )}
        </strong>
        <button
          type="button"
          className="fo-shot-bar-go"
          onClick={() => {
            props.addToSequence(videos.map(card => card.id));
            // The shots' lines come along as subtitles, each tied to its shot.
            props.update(draft => void addLineSubtitles(draft));
          }}
        >
          {msg('按镜头顺序放进成片，台词变字幕', 'Add in shot order, lines as subtitles')}
        </button>
      </div>
    );
  return <Lines props={props} />;
}

/** The film's lines: subtitles for those without, and a voice for those not yet read. */
function Lines({ props }: { props: Props }) {
  const [dubbing, setDubbing] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const captions = linesWithoutSubtitles(props.project);
  const unvoiced = skipped ? [] : linesToDub(props.project);
  const dialog = dubbing && (
    <DubDialog
      project={props.project}
      projectRef={props.projectRef}
      update={props.update}
      importFiles={props.importFiles}
      onClose={() => setDubbing(false)}
    />
  );
  if (!captions.length && !unvoiced.length) return dialog || null;
  const characters = unvoiced.reduce((sum, item) => sum + item.line.length, 0);
  return (
    <div className="fo-shot-bar" role="status">
      <strong>
        {captions.length
          ? msg(
              `成片里 ${captions.length} 句台词还没有字幕`,
              `${captions.length} lines in the film have no subtitle`,
            )
          : msg(
              `成片里 ${unvoiced.length} 句台词还没配音`,
              `${unvoiced.length} lines have no voice`,
            )}
      </strong>
      {captions.length > 0 && (
        <button
          type="button"
          className={unvoiced.length ? undefined : 'fo-shot-bar-go'}
          onClick={() => props.update(draft => void addLineSubtitles(draft))}
        >
          {msg('台词变字幕', 'Add them as subtitles')}
        </button>
      )}
      {unvoiced.length > 0 && !captions.length && (
        <button type="button" onClick={() => setSkipped(true)}>
          {msg('不配音', 'No voices')}
        </button>
      )}
      {unvoiced.length > 0 && (
        <button type="button" className="fo-shot-bar-go" onClick={() => setDubbing(true)}>
          {msg('给台词配音', 'Voice the lines')}
          {cost(voicePrice(characters))}
        </button>
      )}
      {dialog}
    </div>
  );
}
