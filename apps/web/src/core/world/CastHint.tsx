// 认出了…: under a prompt, the cast members it names, before anything is sent, so the user sees
// whose sheets go with the shot, and who goes in words alone.
import { msg } from '../../i18n';
import type { ProjectWorld } from './cast';
import { castInText, planPictures, type CastHit, type PicturePlan } from './cast';
import { Face } from './CastStrip';
import { useWorldLibrary } from './useWorldLibrary';
import './cast.css';

/** The cast a prompt names and which of their pictures would go, given `room` for pictures. */
export function useCastPlan(text: string, world: ProjectWorld | undefined, room: number) {
  const library = useWorldLibrary();
  if (!library || !world) return null;
  const hits = castInText(text, world, library);
  return hits.length ? { hits, plan: planPictures(hits, room) } : null;
}

const names = (hits: CastHit[]) => hits.map(hit => hit.asset.name).join(msg('、', ', '));

function sends(plan: PicturePlan, room: number, video: boolean) {
  if (!room)
    return video
      ? msg(
          '只带文字设定（用首帧时不能再带设定图）',
          'sends their notes only (not with a first frame)',
        )
      : msg(
          '只带文字设定（当前服务不收参考图）',
          'sends their notes only (this provider takes no pictures)',
        );
  const parts = [
    plan.picked.length
      ? msg(
          `会带上 ${plan.picked.length} 张设定图和设定`,
          `sends ${plan.picked.length} sheet pictures and notes`,
        )
      : msg('会带上设定', 'sends their notes'),
  ];
  const bare = plan.without.filter(hit => !hit.look.images.length);
  const full = plan.without.filter(hit => hit.look.images.length);
  if (bare.length)
    parts.push(msg(`${names(bare)} 还没有设定图`, `${names(bare)} has no sheet yet`));
  if (full.length)
    parts.push(
      msg(`参考图满了，${names(full)} 只带文字`, `no room left: ${names(full)} in words only`),
    );
  return parts.join(msg('；', '; '));
}

export default function CastHint({
  cast,
  room,
  video = false,
}: {
  cast: ReturnType<typeof useCastPlan>;
  room: number;
  video?: boolean;
}) {
  if (!cast) return null;
  return (
    <div className="fo-cast-hint" role="status">
      <span>{msg('认出了', 'In this shot')}</span>
      {cast.hits.map(hit => (
        <span key={hit.asset.id} className="fo-cast-chip">
          <Face hit={hit} size={18} />
          {hit.asset.looks.length > 1 ? `${hit.asset.name} · ${hit.look.name}` : hit.asset.name}
        </span>
      ))}
      <span>{sends(cast.plan, room, video)}</span>
    </div>
  );
}
