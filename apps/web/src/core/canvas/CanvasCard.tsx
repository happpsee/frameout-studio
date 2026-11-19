import { memo } from 'react';
import type { Card } from '../../types';
import { failedImage } from '../generation/failed-image';
import { REFERENCE_ROLES } from '../generation/consistency';
import { estimateCost, formatYuan } from '../generation/pricing';
import { CardMedia } from './CardMedia';
import Icon from '../../ui/Icon';
import './CanvasCard.css';

const ICONS = { image: 'image', video: 'film', audio: 'volume' } as const;
const KINDS = { image: '画面', video: '本地视频', audio: '音频' };
export const pending = (card?: Card) => Boolean(card?.job && card.job.status !== 'succeeded');
const statuses: Record<string, string> = {
  submitting: '正在提交',
  queued: '等待生成',
  running: '正在生成',
  paused: '已停止本页等待',
  failed: '生成失败',
  rejected: '被拒绝',
  cancelled: '任务已取消',
};
export const videoStatus = (card: Card) => statuses[card.job?.status ?? ''] ?? '等待查询';
/** The task has ended without a video; querying it again cannot change that. */
export const jobEnded = (card: Card) =>
  ['failed', 'rejected', 'cancelled'].includes(card.job?.status ?? '');
/** One line about a video task for the selected card: status, task id when one exists, reason. */
export function jobNote(card: Card): string {
  const job = card.job;
  if (!job) return '';
  const id = job.id || (jobEnded(card) ? '' : '尚未取得任务号');
  return [videoStatus(card), id, job.error].filter(Boolean).join(' · ');
}

type Props = {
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
  selected,
  dragging,
  reference,
  linked,
  original,
  onSelect,
  onOpen,
  onDuration,
}: Props) {
  const failed = failedImage(card);
  const cost = estimateCost(card);
  return (
    <article
      data-id={card.id}
      className={`fo-card${selected ? ' is-selected' : ''}${dragging ? ' is-dragging' : ''}${reference ? ' is-reference' : ''}${failed ? ' is-failed' : ''}${linked ? ' is-linked' : ''}`}
    >
      <div className="fo-card-top">
        <span>
          <Icon name={ICONS[card.kind]} />
          {failed
            ? card.label
            : pending(card)
              ? '视频任务'
              : card.missingMedia
                ? '素材需重新导入'
                : (card.label ?? KINDS[card.kind])}
        </span>
        <span>
          {pending(card)
            ? videoStatus(card)
            : card.kind === 'image'
              ? (card.size ?? card.ratio ?? '16:9')
              : card.duration
                ? `${Math.round(card.duration * 100) / 100} SEC`
                : card.kind === 'audio'
                  ? '音频'
                  : '视频'}
          {cost !== null && (
            <b className="fo-card-cost" title="按火山方舟价目表估算，以控制台账单为准">
              {' · ≈'}
              {formatYuan(cost)}
            </b>
          )}
        </span>
      </div>
      <button
        type="button"
        className={`fo-media tone-${card.tone ?? 'normal'}`}
        aria-label={`选择素材：${card.name}`}
        onClick={() => onSelect(card.id)}
        onDoubleClick={() => onOpen(card.id)}
      >
        {failed ? (
          <span className="fo-failed-media">
            <strong>{videoStatus(card)}</strong>
            {card.job.error && <span>{card.job.error}</span>}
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
        {reference && (
          <span className="fo-reference-badge">
            {card.role ? `参考 · ${REFERENCE_ROLES[card.role].label}` : '参考'}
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
