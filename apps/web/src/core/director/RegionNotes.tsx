import { msg } from '../../i18n';
import type { Card } from '../../types';
import { readyMedia } from '../generation/workflow-inputs';
import PromptCopy from '../film/PromptCopy';
import type { CritiqueRegion } from './critique';

export default function RegionNotes({
  regions,
  cards,
}: {
  regions: CritiqueRegion[];
  cards: Card[];
}) {
  const ids = [...new Set(regions.map(r => r.cardId))];
  return (
    <section aria-label={msg('局部修改意见', 'Local edits')}>
      {ids.map(id => {
        const card = cards.find(c => c.id === id);
        const group = regions.filter(r => r.cardId === id);
        const available =
          card?.kind === 'image' &&
          readyMedia(card) &&
          group.every(r => !r.mediaId || r.mediaId === card.mediaId);
        return (
          <section key={id} className="fo-region-notes">
            <h4>{card?.name ?? '原图已移除'}</h4>
            {available && (
              <div className="fo-region-frame">
                <img src={card.src} alt={card.name + ' · 模型标注区域'} />
                {group.map((r, i) => (
                  <span
                    aria-hidden="true"
                    key={i}
                    style={{
                      top: r.y + '%',
                      left: r.x + '%',
                      width: r.width + '%',
                      height: r.height + '%',
                    }}
                  >
                    <b>{i + 1}</b>
                  </span>
                ))}
              </div>
            )}
            <ol>
              {group.map((r, i) => (
                <li key={i}>
                  <strong>{r.issue}</strong>
                  <PromptCopy prompt={r.prompt} />
                </li>
              ))}
            </ol>
          </section>
        );
      })}
    </section>
  );
}
