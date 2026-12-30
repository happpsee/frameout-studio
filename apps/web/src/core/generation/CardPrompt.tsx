import CastHint, { useCastPlan } from '../world/CastHint';
import { pictureRoom, type ProjectWorld } from '../world/cast';
import { msg } from '../../i18n';
import { useState } from 'react';
import type { AIConfig, Card, Note } from '../../types';
import Icon from '../../ui/Icon';
import type { CardPromptPlan, PromptAction } from './card-prompt';
import ReferenceStrip from './ReferenceStrip';
import { formatYuan, quote } from './pricing';
import { mentionNames } from './mentions';
import { useMentions } from './MentionMenu';
import { usePromptOptimizer } from './PromptSuggestion';
import { worldBrief } from '../director/director-brain';
import { useWorldLibrary } from '../world/useWorldLibrary';
import { failedImage } from './failed-image';
import { DRAFT_LABEL } from '../canvas/card-links';
import ShotEditor from '../storyboard/ShotEditor';
import { shotDescription, shotText } from '../storyboard/shot-directions';
import type { StoryboardShot } from '../storyboard/shot-cards';
import './CardPrompt.css';

type Props = {
  card: Card;
  plan: CardPromptPlan;
  /** A generation or a shot plan is running. */
  busy: boolean;
  onRun: (action: PromptAction, text: string) => void;
  onClose: () => void;
  onSaveShot: (shot: StoryboardShot, description: string) => void;
  /** The reference images "生成图片" sends, in order; the first `global` are the project's. */
  references: { cards: Card[]; global: number; editable: boolean };
  /** Notes linked into the card: their words go before what is typed here. */
  texts: Note[];
  /** The generation settings: what a run would cost depends on them. */
  config: AIConfig;
  /** The director's chat model, for 导演改写. */
  directorModel: string;
  onReorder: (ids: string[]) => void;
  onUnlink: (id: string) => void;
  toast: (message: string) => void;
  /** The project's world: the cast the prompt names is shown under it. */
  world?: ProjectWorld;
};

function runPrompt(props: Props, text: string, action: PromptAction) {
  const prompt = shotText(text, props.card.storyboard, action.kind === 'image' ? 'image' : 'video');
  if (action.kind === 'redo' && action.unavailable) props.toast(action.unavailable);
  else if (!prompt && !props.texts.length)
    props.toast(
      msg('先写下描述，或从文本拉线连到这里', 'Add a description or connect a text card first.'),
    );
  else props.onRun(action, prompt);
}

/** "优化" for a card's box: the targets its actions allow, and what the card gives as context. */
function useCardOptimizer(
  props: Props,
  text: string,
  names: string[],
  setText: (text: string) => void,
) {
  const { card, plan } = props;
  const video = plan.actions.find(action => action.kind !== 'image');
  const hasFirstFrame =
    video?.kind === 'redo'
      ? Boolean(video.source)
      : card.kind === 'image' || props.references.cards.some(item => item.kind === 'image');
  const library = useWorldLibrary();
  return usePromptOptimizer({
    config: props.config,
    model: props.directorModel,
    targets: [
      ...new Set(plan.actions.map(action => (action.kind === 'image' ? 'image' : 'video'))),
    ],
    input: target => ({
      idea: text,
      target,
      // A video uses its first frame only; the reference images go with "生成图片".
      references:
        target === 'image'
          ? props.references.cards.map((item, index) => ({
              name: names[index],
              about: `${item.kind === 'video' ? '视频' : '图片'}卡片“${item.name}”`,
            }))
          : [],
      notes: props.texts
        .map(note => note.text.trim())
        .filter(Boolean)
        .join('\n'),
      cast: worldBrief(props.world, library, text),
      shot: card.storyboard,
      failure: failedImage(card) ? card.job.error : undefined,
      ...(target === 'video'
        ? {
            firstFrame: hasFirstFrame,
            duration: props.config.duration,
            // A first frame sets the video's shape.
            ...(hasFirstFrame ? {} : { ratio: props.config.videoRatio }),
          }
        : {}),
    }),
    facts: target =>
      target === 'video'
        ? msg(
            `${hasFirstFrame ? '首帧 · ' : ''}${props.config.duration} 秒`,
            `${hasFirstFrame ? 'First frame · ' : ''}${props.config.duration}s`,
          )
        : names.length
          ? msg(`${names.length} 张参考图`, `${names.length} references`)
          : '',
    onUse: setText,
  });
}

/**
 * A card's own prompt box, hanging under the card on the canvas. Several can be open at once,
 * each keeping its own words. Mount with key={card.id} so each card starts from its own.
 */
export default function CardPrompt(props: Props) {
  const { card, plan, busy } = props;
  // Follow saved shot edits (including undo/redo) until the user types a private draft.
  const description = shotDescription(plan.text, card.storyboard);
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? description;
  const setText = (value: string) => setDraft(value === description ? null : value);
  const names = mentionNames(props.references.cards, card);
  const mentions = useMentions(text, setText, names, props.references.cards);
  const run = (action: PromptAction) => runPrompt(props, text, action);
  const primary = plan.actions[0];
  // The hint and the price are for "生成图片": the card's video uses it as a first frame.
  const base = props.references.cards.length;
  const room = pictureRoom({
    provider: props.config.provider,
    imageModel: props.config.imageModel,
    video: false,
    base,
  });
  const cast = useCastPlan(text, props.world, room);
  const optimizer = useCardOptimizer(props, text, names, setText);
  const price = (action: PromptAction) =>
    action.kind === 'image'
      ? quote(props.config, 'image', base + (cast?.plan.picked.length ?? 0))
      : quote(props.config, 'video');
  return (
    <form
      // Typing and selecting text here must not drag the card or pan the canvas.
      className="fo-card-prompt nodrag nopan nowheel"
      aria-label={msg(`${card.name} 的提示词`, `Prompt for ${card.name}`)}
      onSubmit={event => {
        event.preventDefault();
        if (!busy) run(primary);
      }}
    >
      {(card.storyboard || card.label === DRAFT_LABEL) && (
        <ShotEditor
          name={card.name}
          description={text}
          shot={card.storyboard}
          disabled={busy}
          onSave={(shot, description) => {
            props.onSaveShot(shot, description);
            setDraft(null);
          }}
        />
      )}
      {plan.actions.some(action => action.kind === 'image') && (
        <ReferenceStrip
          cards={props.references.cards}
          global={props.references.global}
          editable={props.references.editable}
          onReorder={props.onReorder}
          onUnlink={props.onUnlink}
          onPick={index => mentions.insert(names[index])}
        />
      )}
      {props.texts.length > 0 && (
        <ul className="fo-card-prompt-texts" aria-label={msg('连进来的文本', 'Linked text')}>
          {props.texts.map(note => (
            <li key={note.id} title={note.text}>
              <b>{note.title || msg('文本', 'Text')}</b>
              {note.text.trim().slice(0, 40) || msg('（空）', '(Empty)')}
            </li>
          ))}
        </ul>
      )}
      <div className="fo-card-prompt-field">
        <textarea
          ref={mentions.field}
          value={text}
          rows={2}
          maxLength={4000}
          aria-label={msg('这张素材的提示词', 'Prompt for this asset')}
          placeholder={
            props.references.cards.length
              ? msg(
                  `${plan.placeholder}；输入 @ 引用参考图`,
                  `${plan.placeholder}. Type @ to mention a reference image.`,
                )
              : plan.placeholder
          }
          onChange={event => {
            setText(event.target.value);
            mentions.track();
          }}
          onSelect={mentions.track}
          onKeyDown={event => {
            if (mentions.onKeyDown(event)) return;
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              if (!busy) run(primary);
            }
          }}
        />
        {mentions.menu}
      </div>
      <CastHint cast={cast} room={room} />
      {optimizer.panel}
      <div className="fo-card-prompt-actions">
        <span
          title={msg(
            '按火山方舟价目表估算，以控制台账单为准',
            'Estimate based on Volcengine Ark rates. Check your provider for the final charge.',
          )}
        >
          {busy
            ? msg('正在生成…', 'Generating…')
            : msg('每次生成计费一次', 'Each generation is billed separately')}
        </span>
        {optimizer.button}
        {plan.actions.map((action, index) => (
          <button
            key={action.kind}
            type={index === 0 ? 'submit' : 'button'}
            className={index === 0 ? 'is-primary' : undefined}
            disabled={busy}
            aria-disabled={action.kind === 'redo' && Boolean(action.unavailable)}
            title={
              action.kind === 'redo' && action.unavailable
                ? action.unavailable
                : price(action) !== null
                  ? msg(
                      `预计约 ${formatYuan(price(action)!)}，以控制台账单为准`,
                      `Estimated ${formatYuan(price(action)!)}. Check the provider for the final charge.`,
                    )
                  : undefined
            }
            onClick={index === 0 ? undefined : () => run(action)}
          >
            {action.label}
            {price(action) !== null && (
              <small className="fo-price-tag" aria-hidden="true">
                ≈{formatYuan(price(action)!)}
              </small>
            )}
          </button>
        ))}
        <button
          type="button"
          className="fo-card-prompt-close"
          aria-label={msg('收起输入框', 'Collapse prompt')}
          onClick={props.onClose}
        >
          <Icon name="x" />
        </button>
      </div>
    </form>
  );
}
