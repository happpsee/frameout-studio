// 认出了…: under a prompt, the cast members it names, before anything is sent, so the user sees
// whose sheets go with the shot.
import { msg } from '../../i18n';
import type { ProjectWorld } from './cast';
import { castInText } from './cast';
import { Face } from './CastStrip';
import { useWorldLibrary } from './useWorldLibrary';
import './cast.css';

export default function CastHint({ text, world }: { text: string; world?: ProjectWorld }) {
  const library = useWorldLibrary();
  if (!library || !world) return null;
  const hits = castInText(text, world, library);
  if (!hits.length) return null;
  const pictures = hits.reduce((sum, hit) => sum + Math.min(2, hit.look.images.length), 0);
  return (
    <div className="fo-cast-hint" role="status">
      <span>{msg('认出了', 'In this shot')}</span>
      {hits.map(hit => (
        <span key={hit.asset.id} className="fo-cast-chip">
          <Face hit={hit} size={18} />
          {hit.asset.looks.length > 1 ? `${hit.asset.name} · ${hit.look.name}` : hit.asset.name}
        </span>
      ))}
      <span>
        {pictures
          ? msg(`会带上 ${pictures} 张设定图和设定`, `sends ${pictures} sheet pictures and notes`)
          : msg('会带上设定（还没有设定图）', 'sends their notes (no sheet pictures yet)')}
      </span>
    </div>
  );
}
