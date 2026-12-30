import { msg } from '../../i18n';
import { editorText as t } from '../editor-text';
import type { CSSProperties, RefObject } from 'react';
import type { Card } from '../../types';
import { REFERENCE_ROLES, usableReference } from '../generation/consistency';
import { failedImage } from '../generation/failed-image';
import type { Regeneration } from '../generation/regenerate';
import { jobEnded, pending } from './CanvasCard';
import { engineImage } from '../generation/useEngineTasks';
import Icon from '../../ui/Icon';
import { PartEditButton } from './PartEditDialog';
import RedrawButton, { type Redraw } from './RedrawButton';
import './SelectionActions.css';

interface SelectionActionsProps {
  card: Card;
  /** The card is scrolled out of view; the bar stays mounted but hidden. */
  outside: boolean;
  style: CSSProperties;
  barRef: RefObject<HTMLDivElement | null>;
  /** A generation or a shot plan is running. */
  busy: boolean;
  isReference: boolean;
  /** What "再来一张" would run; null hides it (the card was not generated). */
  regeneration: Regeneration | null;
  onGenerateVideo: () => void;
  onRegenerate: () => void;
  onResume: () => void;
  onToggleReference: () => void;
  /** Keeps the picture in a world, as a character, prop, scene or style. */
  onSaveToWorld?: () => void;
  /** Steps a reference through 角色 / 场景 / 道具 / 风格 / unset. */
  onCycleRole?: () => void;
  onAddShot: () => void;
  /** Puts a video's or an audio card's sound on the film's sound track. */
  onAddSound: () => void;
  /** Makes an audio card from a video's sound. */
  onExtractAudio: () => void;
  /** Lays an audio card's sound under the whole film. */
  onUseAsMusic: () => void;
  /** Opens the dialog that cuts a piece out of a video into a new card. */
  onTrim: () => void;
  onDownload: () => void;
  onRemove: () => void;
  /** 局部修改: a new picture from this one, with the painted part (or all of it) changed. */
  partEdit?: {
    price: (painted: boolean) => number | null;
    run: (ask: string, marked: Blob | null) => void;
  };
  /** A video refused for a real face: redraw its first frame with Ark. */
  redraw?: Redraw;
}

/** The action bar that floats above the selected card. */
export default function SelectionActions({
  card,
  outside,
  style,
  barRef,
  busy,
  isReference,
  regeneration,
  onGenerateVideo,
  onRegenerate,
  onResume,
  onToggleReference,
  onSaveToWorld,
  onCycleRole,
  onAddShot,
  onAddSound,
  onExtractAudio,
  onUseAsMusic,
  onTrim,
  onDownload,
  onRemove,
  partEdit,
  redraw,
}: SelectionActionsProps) {
  const waiting = pending(card);
  const unavailable = waiting || card.missingMedia;
  // A failed image can only be retried or deleted.
  const failed = failedImage(card);
  const audio = card.kind === 'audio';
  return (
    <div
      ref={barRef}
      className={`fo-selection-actions${outside ? ' is-outside' : ''}`}
      style={style}
      aria-hidden={outside}
    >
      <span className="fo-selected-name" title={card.prompt}>
        {card.name}
      </span>
      {!failed && !audio && (
        <button
          type="button"
          className="fo-small-button"
          disabled={busy || card.kind === 'video' || unavailable}
          onClick={onGenerateVideo}
        >
          <Icon name="film" />
          <span>{t('图生视频')}</span>
        </button>
      )}
      {redraw && <RedrawButton busy={busy} {...redraw} />}
      {regeneration && (
        <RegenerateButton regeneration={regeneration} busy={busy} onClick={onRegenerate} />
      )}
      {waiting && !jobEnded(card) && !engineImage(card) && !card.job?.engine && (
        <button type="button" className="fo-small-button" disabled={busy} onClick={onResume}>
          <Icon name="clock" />
          <span>{t('继续查询')}</span>
        </button>
      )}
      {card.kind === 'image' && !failed && (
        <button
          type="button"
          className={`fo-small-button fo-reference-toggle${isReference ? ' is-active' : ''}`}
          aria-pressed={isReference}
          disabled={!usableReference(card)}
          onClick={onToggleReference}
        >
          <Icon name="copy" />
          <span>{isReference ? t('取消参考') : t('设为参考')}</span>
        </button>
      )}
      {card.kind === 'image' && !failed && partEdit && (
        <PartEditButton card={card} busy={busy} {...partEdit} />
      )}
      {card.kind === 'image' && !failed && onSaveToWorld && (
        <button
          type="button"
          className="fo-small-button"
          disabled={!usableReference(card)}
          onClick={onSaveToWorld}
        >
          <Icon name="folder" />
          <span>{msg('存入世界观', 'Save to a world')}</span>
        </button>
      )}
      {isReference && onCycleRole && (
        <button
          type="button"
          className="fo-small-button"
          title={t('告诉模型这张参考图是什么：角色、场景、道具或风格。再点切换')}
          onClick={onCycleRole}
        >
          <span>
            {card.role
              ? msg(
                  `用途：${REFERENCE_ROLES[card.role].label}`,
                  `Role: ${REFERENCE_ROLES[card.role].label}`,
                )
              : t('标注用途')}
          </span>
        </button>
      )}
      {!failed && !audio && (
        <button
          type="button"
          className="fo-small-button fo-add-shot"
          disabled={unavailable}
          onClick={onAddShot}
        >
          <Icon name="plus" />
          <span>{t('加入成片')}</span>
        </button>
      )}
      {!failed && (
        <MediaButtons
          card={card}
          unavailable={Boolean(unavailable)}
          onAddSound={onAddSound}
          onUseAsMusic={onUseAsMusic}
          onTrim={onTrim}
          onExtractAudio={onExtractAudio}
        />
      )}
      {card.provider && !failed && (
        <button
          type="button"
          className="fo-icon-button"
          aria-label={t('下载生成素材')}
          disabled={unavailable}
          onClick={onDownload}
        >
          <Icon name="download" />
        </button>
      )}
      <button
        type="button"
        className="fo-icon-button"
        aria-label={t('删除选中素材')}
        disabled={busy}
        onClick={onRemove}
      >
        <Icon name="trash" />
      </button>
    </div>
  );
}

/** What can be done with a card's sound and length: take its sound, use it as music, cut it. */
function MediaButtons({
  card,
  unavailable,
  onAddSound,
  onUseAsMusic,
  onTrim,
  onExtractAudio,
}: Pick<
  SelectionActionsProps,
  'card' | 'onAddSound' | 'onUseAsMusic' | 'onTrim' | 'onExtractAudio'
> & {
  unavailable: boolean;
}) {
  const audio = card.kind === 'audio';
  return (
    <>
      {card.kind !== 'image' && (
        <button
          type="button"
          className="fo-small-button"
          disabled={unavailable}
          title={msg('把这段声音放到成片的音频轨上', 'Add this sound to the film’s audio track')}
          onClick={onAddSound}
        >
          <Icon name="volume" />
          <span>{t('加入音轨')}</span>
        </button>
      )}
      {audio && (
        <button
          type="button"
          className="fo-small-button"
          disabled={unavailable}
          title={msg(
            '铺满整部成片，短了自动重复，长了在结尾淡出',
            'Play throughout the film. Short tracks loop and longer tracks fade out at the end.',
          )}
          onClick={onUseAsMusic}
        >
          <Icon name="film" />
          <span>{msg('设为背景音乐', 'Use as background music')}</span>
        </button>
      )}
      {card.kind === 'video' && (
        <button
          type="button"
          className="fo-small-button"
          disabled={unavailable}
          title={msg(
            '选一段剪出来，做成一张新卡片，原视频不变',
            'Create a new clip and keep the original video',
          )}
          onClick={onTrim}
        >
          <Icon name="film" />
          <span>{t('剪一段')}</span>
        </button>
      )}
      {card.kind === 'video' && (
        <button
          type="button"
          className="fo-small-button"
          disabled={unavailable}
          title={msg(
            '把这段视频的声音单独做成一张音频卡片',
            'Create a separate audio card from this video',
          )}
          onClick={onExtractAudio}
        >
          <Icon name="copy" />
          <span>{t('提取音频')}</span>
        </button>
      )}
    </>
  );
}

/** A new paid request with the same prompt; unavailable reasons stay readable on hover and click. */
function RegenerateButton({
  regeneration,
  busy,
  onClick,
}: {
  regeneration: Regeneration;
  busy: boolean;
  onClick: () => void;
}) {
  const label = regeneration.mode === 'video' ? t('再来一条') : t('再来一张');
  const hint = !regeneration.ok
    ? regeneration.reason
    : regeneration.replaces
      ? t('用同样的提示词重新生成，结果替换这张失败的卡片，会再计费一次')
      : msg(
          `用同样的提示词${regeneration.source ? '和首帧' : ''}重新生成，会再计费一次`,
          `Generate again with the same prompt${regeneration.source ? ' and first frame' : ''}. This incurs another charge.`,
        );
  return (
    <button
      type="button"
      className={`fo-small-button fo-regenerate${regeneration.ok ? '' : ' is-unavailable'}`}
      disabled={busy}
      aria-disabled={!regeneration.ok}
      aria-label={`${label}：${hint}`}
      title={hint}
      onClick={onClick}
    >
      <Icon name="redo" />
      <span>{label}</span>
    </button>
  );
}
