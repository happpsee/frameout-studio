import { msg } from '../../i18n';
import { useState } from 'react';
import type { Card, Shot } from '../../types';
import { takeTrimError } from './shot-takes';

export default function ShotTakePicker({
  shot,
  takes,
  onPreview,
  onApply,
}: {
  shot: Shot;
  takes: Card[];
  onPreview: (card: Card) => void;
  onApply: (id: string) => void;
}) {
  const [selected, setSelected] = useState(shot.cardId);
  if (takes.length < 2) return null;
  const candidate =
    takes.find(card => card.id === selected) ?? takes.find(card => card.id === shot.cardId)!;
  const reason = takeTrimError(shot, candidate);
  return (
    <div className="fo-shot-takes">
      <label className="fo-inspector-field">
        <span>{msg('镜头版本', 'Shot takes')}</span>
        <select value={candidate.id} onChange={event => setSelected(event.target.value)}>
          {takes.map((card, index) => (
            <option key={card.id} value={card.id}>
              第 {index + 1} 版 · {card.name}
              {card.id === shot.cardId ? '（当前）' : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="fo-inspector-row">
        <button
          type="button"
          disabled={candidate.missingMedia}
          onClick={() => onPreview(candidate)}
        >
          {msg('预览此版', 'Preview take')}
        </button>
        <button
          type="button"
          disabled={candidate.id === shot.cardId || !!reason}
          onClick={() => onApply(candidate.id)}
        >
          {msg('用于此镜头', 'Use for this shot')}
        </button>
      </div>
      {reason && <span className="fo-inspector-note">{reason}</span>}
    </div>
  );
}
