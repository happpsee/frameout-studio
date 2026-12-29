import { msg } from '../../i18n';
import { editorText as t } from '../editor-text';
import type { Card, ProjectState, UpdateProject } from '../../types';
import ShotReviews from '../film/ShotReviews';
import { rowPick, shotSections, type ShotRow } from './shot-list';
import { scriptShots } from './notes';
import { CardMedia } from './CardMedia';
import { outdatedCount, outdatedReason, type OutdatedReason } from '../storyboard/outdated';
import { OutdatedBadge, pending, videoStatus } from './CanvasCard';
import './ShotList.css';

type Props = {
  outdated?: ReadonlyMap<string, OutdatedReason>;
  update: UpdateProject;
  project: ProjectState;
  onPreview: (card: Card) => void;
  /** Appends one card to the sequence. */
  onAddShot: (id: string) => void;
  /** Leaves the list and shows the card (or script) where it is on the canvas. */
  onLocate: (target: { card?: Card; noteId?: string }) => void;
};

/**
 * The project as a plain list, for working without the canvas: each script with its shots,
 * each shot with its image, its videos and one button to put it in the cut. It reads the same
 * cards and notes as the canvas; nothing is stored separately.
 */
export default function ShotList({
  project,
  outdated,
  update,
  onPreview,
  onAddShot,
  onLocate,
}: Props) {
  const sections = shotSections(project);
  const inCut = new Set(project.sequence.map(shot => shot.cardId));
  const empty = !project.cards.length && !project.notes?.length;
  return (
    <div className="fo-shot-list" aria-label={msg('镜头列表', 'Shot list')}>
      {!!outdated?.size && (
        <p className="fo-outdated-summary" role="status">
          <strong>{outdatedCount(outdated.size)}</strong>
          {msg('可在画布上选择要重做的素材。', 'Choose which assets to remake on the canvas.')}
        </p>
      )}
      {(project.sequence.length > 0 || !!project.reviews?.length) && (
        <ShotReviews project={project} update={update} />
      )}
      {empty && (
        <p className="fo-shot-empty">
          {msg(
            '还没有素材。在下方输入框生成，或回画布添加。',
            'No assets yet. Generate a shot below or add media on the canvas.',
          )}
        </p>
      )}
      {sections.map(section => (
        <section key={section.id} aria-label={section.title}>
          {!(empty && section.id === 'loose') && (
            <header>
              <h2>{section.title}</h2>
              <span>
                {section.note
                  ? msg(
                      `脚本 ${scriptShots(section.note.text).length} 个镜头 · 已有 ${section.rows.length} 个`,
                      `${scriptShots(section.note.text).length} planned · ${section.rows.length} available`,
                    )
                  : msg(
                      `${section.rows.length} 个`,
                      `${section.rows.length} ${section.rows.length === 1 ? 'asset' : 'assets'}`,
                    )}
              </span>
              {section.note && (
                <button type="button" onClick={() => onLocate({ noteId: section.note!.id })}>
                  {t('在画布中编辑脚本')}
                </button>
              )}
            </header>
          )}
          {section.note && !section.rows.length && (
            <p className="fo-shot-empty">
              {t('这份脚本还没有生成画面。回画布选中它，点「编排分镜」。')}
            </p>
          )}
          <ol>
            {section.rows.map((row, index) => (
              <Row
                key={row.card.id}
                row={row}
                outdated={outdated}
                index={index}
                inCut={inCut}
                onPreview={onPreview}
                onAddShot={onAddShot}
                onLocate={onLocate}
              />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

function Thumb({
  card,
  reason,
  onPreview,
}: {
  card: Card;
  reason?: OutdatedReason;
  onPreview: (card: Card) => void;
}) {
  const waiting = pending(card);
  return (
    <button
      type="button"
      className="fo-shot-thumb"
      aria-label={msg(`预览：${card.name}`, `Preview: ${card.name}`)}
      aria-description={reason && outdatedReason(reason)}
      disabled={waiting || card.missingMedia}
      onClick={() => onPreview(card)}
    >
      <CardMedia card={card} />
      {reason && <OutdatedBadge reason={reason} />}
      <span>{waiting ? videoStatus(card) : card.kind === 'video' ? t('视频') : t('图片')}</span>
    </button>
  );
}

function Row({
  row,
  outdated,
  index,
  inCut,
  onPreview,
  onAddShot,
  onLocate,
}: {
  row: ShotRow;
  index: number;
  inCut: Set<string>;
} & Pick<Props, 'outdated' | 'onPreview' | 'onAddShot' | 'onLocate'>) {
  const { card, takes } = row;
  const pick = rowPick(row);
  const added = [card, ...takes].some(item => inCut.has(item.id));
  return (
    <li>
      <span className="fo-shot-number">{String(index + 1).padStart(2, '0')}</span>
      <div className="fo-shot-media">
        <Thumb card={card} reason={outdated?.get(card.id)} onPreview={onPreview} />
        {takes.map(take => (
          <Thumb key={take.id} card={take} reason={outdated?.get(take.id)} onPreview={onPreview} />
        ))}
      </div>
      <p title={card.prompt}>{card.prompt || card.job?.prompt || card.name}</p>
      <div className="fo-shot-actions">
        <button
          type="button"
          className="is-primary"
          disabled={!pick}
          title={pick ? undefined : t('这个镜头还没有完成')}
          onClick={() => pick && onAddShot(pick.id)}
        >
          {added ? t('再加一次') : pick?.kind === 'video' ? t('视频加入成片') : t('加入成片')}
        </button>
        <button type="button" onClick={() => onLocate({ card })}>
          {t('在画布中查看')}
        </button>
      </div>
    </li>
  );
}
