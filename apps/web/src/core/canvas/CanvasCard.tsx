import { displayProviderError } from '../generation/provider-error-text';
import { generationLabel } from '../generation/card-label';
import { msg, useLocale } from '../../i18n';
import { type EditorMessage, editorText as t } from '../editor-text';
import { memo } from 'react';
import { pending } from './pending';
import type { Card } from '../../types';
import { failedImage } from '../generation/failed-image';
import { REFERENCE_ROLES } from '../generation/consistency';
import { estimateCost, formatYuan } from '../generation/pricing';
import { outdatedReason, type OutdatedReason } from '../storyboard/outdated';
import { CardMedia } from './CardMedia';
import Icon from '../../ui/Icon';
import './CanvasCard.css';

const stockLabels = ['示例素材', '本地素材', '待生成', '剪辑片段', '提取的音频'] as const;
function displayCardLabel(label?: string) {
  if (!label) return label;
  const stock = stockLabels.find(item => item === label);
  return stock ? t(stock) : generationLabel(label);
}

const ICONS = { image: 'image', video: 'film', audio: 'volume' } as const;
const KINDS = { image: '画面', video: '本地视频', audio: '音频' };
export { pending } from './pending';
const statuses: Record<string, EditorMessage> = {
  submitting: '正在提交',
  queued: '等待生成',
  running: '正在生成',
  paused: '已停止本页等待',
  failed: '生成失败',
  rejected: '被拒绝',
  cancelled: '任务已取消',
};
export const videoStatus = (card: Card) => t(statuses[card.job?.status ?? ''] ?? '等待查询');
/** The task has ended without a video; querying it again cannot change that. */
export const jobEnded = (card: Card) =>
  ['failed', 'rejected', 'cancelled'].includes(card.job?.status ?? '');
/**
 * One line about a video task for the selected card: status, task id when one exists, reason.
 * `reason` says why in place of the provider's words when the studio knows better.
 */
export function jobNote(card: Card, reason?: string): string {
  const job = card.job;
  if (!job) return '';
  const id = job.id || (jobEnded(card) ? '' : t('尚未取得任务号'));
  return [videoStatus(card), id, reason ?? (job.error && displayProviderError(job.error))]
    .filter(Boolean)
    .join(' · ');
}

export function OutdatedBadge({ reason }: { reason: OutdatedReason }) {
  return (
    <b className="fo-outdated-badge" title={outdatedReason(reason)}>
      {msg('已过期', 'Outdated')}
    </b>
  );
}

type Props = {
  outdated?: OutdatedReason;
  card: Card;
  selected: boolean;
  dragging: boolean;
  reference: boolean;
  /** Connected to the selection: its first frame, a video made from it, or its script's result. */
  linked?: boolean;
  /** Drawn large enough to need the stored file instead of its thumbnail. */
  original?: boolean;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onDuration: (card: Card, duration: number) => void;
};

// Memoized so a drag frame or a selection change re-renders only the cards it touches.
export const CanvasCard = memo(function CanvasCard({
  card,
  outdated,
  selected,
  dragging,
  reference,
  linked,
  original,
  onSelect,
  onOpen,
  onDuration,
}: Props) {
  useLocale();
  const failed = failedImage(card);
  const cost = estimateCost(card);
  const label = displayCardLabel(card.label);
  return (
    <article
      data-id={card.id}
      className={`fo-card${selected ? ' is-selected' : ''}${dragging ? ' is-dragging' : ''}${reference ? ' is-reference' : ''}${failed ? ' is-failed' : ''}${linked ? ' is-linked' : ''}`}
    >
      <div className="fo-card-top">
        <span>
          <Icon name={ICONS[card.kind]} />
          {failed
            ? label
            : pending(card)
              ? t('视频任务')
              : card.missingMedia
                ? msg('素材需重新导入', 'Reimport required')
                : (label ??
                  msg(
                    KINDS[card.kind],
                    { image: 'Image', video: 'Local video', audio: 'Audio' }[card.kind],
                  ))}
        </span>
        <span>
          {pending(card)
            ? videoStatus(card)
            : card.kind === 'image'
              ? (card.size ?? card.ratio ?? '16:9')
              : card.duration
                ? `${Math.round(card.duration * 100) / 100} SEC`
                : card.kind === 'audio'
                  ? msg('音频', 'Audio')
                  : msg('视频', 'Video')}
          {cost !== null && (
            <b className="fo-card-cost" title={t('按火山方舟价目表估算，以控制台账单为准')}>
              {' · ≈'}
              {formatYuan(cost)}
            </b>
          )}
        </span>
      </div>
      <button
        type="button"
        className={`fo-media tone-${card.tone ?? 'normal'}`}
        aria-label={msg(`选择素材：${card.name}`, `Select asset: ${card.name}`)}
        aria-description={outdated && outdatedReason(outdated)}
        onClick={() => onSelect(card.id)}
        onDoubleClick={() => onOpen(card.id)}
      >
        {failed ? (
          <span className="fo-failed-media">
            <strong>{videoStatus(card)}</strong>
            {card.job.error && <span>{displayProviderError(card.job.error)}</span>}
          </span>
        ) : (
          <>
            <CardMedia
              card={card}
              original={original}
              onDuration={duration => onDuration(card, duration)}
            />
            <span className="fo-media-marker">{card.kind === 'image' ? '+' : '▶'}</span>
          </>
        )}
        {pending(card) && !failed && <span className="fo-job-status">{videoStatus(card)}</span>}
        {outdated && <OutdatedBadge reason={outdated} />}
        {reference && (
          <span className="fo-reference-badge">
            {card.role
              ? msg(
                  `参考 · ${REFERENCE_ROLES[card.role].label}`,
                  `Reference · ${REFERENCE_ROLES[card.role].label}`,
                )
              : t('参考')}
          </span>
        )}
      </button>
      <div className="fo-card-bottom">
        <span title={card.prompt}>{card.name}</span>
        <span>
          {card.provider?.toUpperCase() ??
            (card.mediaId || card.sessionOnly ? 'LOCAL' : 'EXPLORATION')}
        </span>
      </div>
    </article>
  );
});
