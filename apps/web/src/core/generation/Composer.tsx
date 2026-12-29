import CastHint, { useCastPlan } from '../world/CastHint';
import { pictureRoom, type ProjectWorld } from '../world/cast';
import { supportsReferences } from './consistency';
import { msg } from '../../i18n';
import type { RefObject } from 'react';
import type { Card, GenerationMode } from '../../types';
import type { useGeneration } from './useGeneration';
import { isDesktop } from '../../platform';
import ComposerParameters from './ComposerParameters';
import { ConsistencyBar } from './ConsistencyDialog';
import DesktopGenerationSettings from './DesktopGenerationSettings';
import { formatYuan, quote } from './pricing';
import { usePromptOptimizer } from './PromptSuggestion';
import { worldBrief } from '../director/director-brain';
import { useWorldLibrary } from '../world/useWorldLibrary';
import Icon from '../../ui/Icon';
import Select from '../../ui/Select';
import { sourced } from '../../shell/settings/account';
import { providerLabel } from '../../shell/settings/model-options';

const modeOptions = () => [
  { value: 'image', label: msg('图片', 'Image') },
  { value: 'video', label: msg('视频', 'Video') },
];

interface ComposerProps {
  generation: ReturnType<typeof useGeneration>;
  /** A generation or a shot plan is running. */
  busy: boolean;
  notes: string;
  references: Card[];
  /** Status of the selected card's video job or temporary link; empty when none. */
  taskNote: string;
  onConsistency: () => void;
  onSettings: () => void;
  formRef: RefObject<HTMLFormElement | null>;
  promptRef: RefObject<HTMLTextAreaElement | null>;
  /** The project's world: the cast the prompt names is shown under it. */
  world?: ProjectWorld;
  /** The director's chat model, for 导演改写. */
  directorModel: string;
}

/** 导演改写 for the main box: the director knows the references, notes and the cast named. */
function useComposerDirector(
  generation: ReturnType<typeof useGeneration>,
  references: Card[],
  notes: string,
  world: ProjectWorld | undefined,
  model: string,
) {
  const { config, mode } = generation;
  const library = useWorldLibrary();
  return usePromptOptimizer({
    config,
    model,
    targets: [mode === 'video' ? 'video' : 'image'],
    input: target => ({
      idea: generation.prompt,
      target,
      references: references.map(card => ({ about: `参考卡片“${card.name}”` })),
      notes,
      cast: worldBrief(world, library, generation.prompt),
      ...(target === 'video'
        ? { firstFrame: false, duration: config.duration, ratio: config.videoRatio }
        : {}),
    }),
    facts: target =>
      target === 'video' ? msg(`${config.duration} 秒`, `${config.duration}s`) : '',
    onUse: generation.setPrompt,
  });
}

export default function Composer({
  generation,
  busy,
  notes,
  references,
  taskNote,
  onConsistency,
  onSettings,
  formRef,
  promptRef,
  world,
  directorModel,
}: ComposerProps) {
  const desktop = isDesktop();
  const { config: settings, mode } = generation;
  const video = mode === 'video';
  // Videos may run elsewhere (万相, the 帧外账号): shown as they will run.
  const config = video ? sourced(settings, 'video') : settings;
  // 万相 makes a video with no first frame with its text-to-video model.
  const model = !video
    ? config.imageModel
    : config.provider === 'dashscope'
      ? 'wan2.6-t2v'
      : config.videoModel;
  // What generate() sends: the project's references go with images only, where they are taken.
  const { provider, imageModel } = config;
  const base = !video && supportsReferences(provider) ? references.length : 0;
  const room = pictureRoom({ provider, imageModel, video, base });
  const cast = useCastPlan(generation.prompt, world, room);
  const picked = base + (cast?.plan.picked.length ?? 0);
  // A video from here starts from words alone, with no first frame.
  const price = quote(config, video ? 'video' : 'image', picked, video);
  const optimizer = useComposerDirector(generation, references, notes, world, directorModel);
  return (
    <form
      ref={formRef}
      className={`fo-composer${busy ? ' is-busy' : ''}`}
      onSubmit={event => {
        event.preventDefault();
        if (!busy) void generation.generate();
      }}
    >
      <div className="fo-composer-top">
        <label htmlFor="fo-prompt">
          {desktop
            ? msg('提示词', 'Prompt')
            : msg('让想法，先有一个画面。', 'What do you want to create?')}
        </label>
        {!desktop && (
          <ComposerParameters
            config={settings}
            video={mode === 'video'}
            disabled={busy}
            onChange={generation.setConfig}
            onSettings={onSettings}
          />
        )}
        <Select
          className="fo-generation-mode"
          value={mode}
          onChange={value => generation.setMode(value as GenerationMode)}
          options={modeOptions()}
          label={msg('生成模式', 'Generation mode')}
          disabled={busy}
        />
      </div>
      <ConsistencyBar notes={notes} references={references} onOpen={onConsistency} />
      <textarea
        ref={promptRef}
        className="fo-prompt"
        id="fo-prompt"
        rows={2}
        placeholder={msg(
          '描述你想生成的画面或镜头…',
          'Describe the image or shot you want to create…',
        )}
        maxLength={4000}
        value={generation.prompt}
        onChange={event => generation.setPrompt(event.target.value)}
        onKeyDown={event => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            void generation.generate();
          }
        }}
      />
      <CastHint cast={cast} room={room} video={video} />
      {optimizer.panel}
      {desktop && (
        <DesktopGenerationSettings
          config={settings}
          video={mode === 'video'}
          disabled={busy}
          onChange={generation.setConfig}
          onSettings={onSettings}
        />
      )}
      {taskNote && (
        <p className="fo-task-note" role="status">
          {taskNote}
        </p>
      )}
      <div className="fo-composer-bottom">
        {!busy && !config.key ? (
          <button type="button" className="fo-connect-service" onClick={onSettings}>
            {msg('连接生成服务', 'Connect a provider')}
            <Icon name="arrow-up-right" />
          </button>
        ) : (
          <span className="fo-generation-state">
            {busy
              ? msg(
                  '已提交，完成后自动放进画布',
                  'Submitted. The result will appear on the canvas.',
                )
              : `${providerLabel(config.provider, config.baseUrl)} · ${model}`}
          </span>
        )}
        {optimizer.button}
        <button
          type="submit"
          className="fo-generate-button"
          disabled={busy}
          title={
            price !== null
              ? msg(
                  `预计约 ${formatYuan(price)}，以控制台账单为准`,
                  `Estimated ${formatYuan(price)}. Check the provider for the final charge.`,
                )
              : ['manifest', 'fal', 'imagineart'].includes(config.provider)
                ? msg('价格以服务商为准', 'Check the provider for pricing')
                : undefined
          }
        >
          <Icon name="sparkles" />
          <span>
            {mode === 'video'
              ? msg('生成视频', 'Generate video')
              : msg('生成图片', 'Generate image')}
          </span>
          {price !== null && (
            <small className="fo-price-tag" aria-hidden="true">
              ≈{formatYuan(price)}
            </small>
          )}
          <Icon name="arrow-up-right" />
        </button>
      </div>
      <div className="fo-generation-line" />
    </form>
  );
}
