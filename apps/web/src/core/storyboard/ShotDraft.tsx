// The face of an empty shot card: framing, camera, length, what it shows and what is said.
import { msg } from '../../i18n';
import type { Card } from '../../types';
import './storyboard.css';

export default function ShotDraft({ card }: { card: Card }) {
  const shot = card.storyboard!;
  const meta = [
    !shot.manual && shot.framing,
    !shot.manual && shot.motion,
    msg(`${shot.seconds} 秒`, `${shot.seconds}s`),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="fo-shot-draft">
      <span className="fo-shot-draft-meta">{meta}</span>
      <p className="fo-shot-draft-line">{card.prompt}</p>
      {!shot.manual && shot.dialogue && <p className="fo-shot-draft-say">{shot.dialogue}</p>}
    </div>
  );
}
