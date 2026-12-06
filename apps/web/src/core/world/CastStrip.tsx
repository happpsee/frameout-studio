// 本集演员表: the strip under the studio's header. It shows which world the project belongs to and
// who is in its cast; a shot that names one of them brings in their sheet when it is generated.
// Shown only to people who keep worlds: a one-off short keeps the studio as it was.
import { useState } from 'react';
import { msg } from '../../i18n';
import type { AIConfig, ProjectState, UpdateProject } from '../../types';
import Icon from '../../ui/Icon';
import { castMembers, type CastHit } from './cast';
import CastDrawer from './CastDrawer';
import SheetButton from './SheetButton';
import { useMediaUrl } from './useMediaUrl';
import { useWorldLibrary } from './useWorldLibrary';
import { attempt, SHEET_VIEWS } from './world-library';
import { listProjects } from '../project/projects';
import { teamWorld } from '../team/team-import';
import { useTeamAssets } from '../team/TeamCastSection';
import { TeamBadge } from '../team/TeamVersionDialog';
import './cast.css';

export function Face({ hit, size = 24 }: { hit: CastHit; size?: number }) {
  const image = hit.look.images.find(item => item.view === SHEET_VIEWS[0]) ?? hit.look.images[0];
  const url = useMediaUrl(image?.mediaId);
  return (
    <span className="fo-cast-face" style={{ width: size, height: size }} aria-hidden="true">
      {url ? <img src={url} alt="" /> : hit.asset.name.slice(0, 1)}
    </span>
  );
}

// Projects whose owner said they are not part of any world: the strip stays out of their way.
const DECLINED_KEY = 'frameout-no-world-v1';
function declined(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(DECLINED_KEY) || '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
function decline(projectId: string) {
  try {
    localStorage.setItem(DECLINED_KEY, JSON.stringify([...declined(), projectId].slice(-200)));
  } catch {
    /* Without storage it only stays hidden until the studio is opened again. */
  }
}

export default function CastStrip({
  projectId,
  project,
  update,
  config,
  directorModel,
}: {
  projectId: string;
  project: ProjectState;
  update: UpdateProject;
  /** For drawing a sheet for someone who has none. */
  config: AIConfig;
  directorModel: string;
}) {
  const library = useWorldLibrary();
  const [adding, setAdding] = useState(false);
  const [hidden, setHidden] = useState(() => declined().includes(projectId));
  // A team project can bring in its team's assets, even before the user keeps worlds.
  const [team] = useState(() => listProjects().find(item => item.id === projectId)?.team);
  const teamAssets = useTeamAssets(team?.id);
  if (!library || (!library.worlds.length && !team)) return null;
  const world = library.worlds.find(item => item.id === project.world?.id);
  const startWithTeam = () =>
    team &&
    attempt(
      teamWorld(team).then(made => {
        update(draft => void (draft.world = { id: made.id, cast: [] }));
        setAdding(true);
      }),
    );
  if (!world && hidden) return null;
  if (!world)
    return (
      <div className="fo-cast-strip" role="region" aria-label={msg('世界观', 'World')}>
        {library.worlds.length > 0 && (
          <label className="fo-cast-pick">
            <span>{msg('把这个项目放进世界观', 'Put this project in a world')}</span>
            <select
              value=""
              onChange={event =>
                update(draft => void (draft.world = { id: event.target.value, cast: [] }))
              }
            >
              <option value="" disabled>
                {msg('选择…', 'Choose…')}
              </option>
              {library.worlds.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {team && !library.worlds.some(item => item.teamId === team.id) && (
          <button type="button" className="fo-cast-add" onClick={startWithTeam}>
            + {msg(`用团队「${team.name}」的资产`, `Use ${team.name}’s assets`)}
          </button>
        )}
        <button
          type="button"
          className="fo-cast-decline"
          onClick={() => {
            decline(projectId);
            setHidden(true);
          }}
        >
          {msg('不用，这是单独的短片', 'No, this one stands alone')}
        </button>
      </div>
    );
  const members = castMembers(project.world, library);
  return (
    <div className="fo-cast-strip" role="region" aria-label={msg('本集演员表', 'Cast')}>
      <strong>{msg('本集演员表', 'Cast')}</strong>
      <span className="fo-cast-world">{msg(`来自 ${world.name}`, `from ${world.name}`)}</span>
      {members.map(hit => (
        <span key={hit.asset.id} className="fo-cast-chip">
          <Face hit={hit} />
          {hit.asset.looks.length > 1 ? `${hit.asset.name} · ${hit.look.name}` : hit.asset.name}
          <TeamBadge
            asset={hit.asset}
            newest={
              teamAssets.find(version => version.assetId === hit.asset.fromTeam?.assetId)?.number
            }
          />
          {!hit.look.images.length && (
            <SheetButton
              asset={hit.asset}
              look={hit.look}
              config={config}
              model={directorModel}
              compact
            />
          )}
          <button
            type="button"
            aria-label={msg(`从演员表移除${hit.asset.name}`, `Remove ${hit.asset.name}`)}
            onClick={() =>
              update(draft => {
                if (draft.world)
                  draft.world.cast = draft.world.cast.filter(item => item.assetId !== hit.asset.id);
              })
            }
          >
            <Icon name="x" />
          </button>
        </span>
      ))}
      {!members.length && (
        <span className="fo-cast-world">
          {msg(
            '还没有人：加进来以后，写镜头时写名字就会自动带上设定图',
            'Add who appears: name them in a shot and their sheet goes with it',
          )}
        </span>
      )}
      <button type="button" className="fo-cast-add" onClick={() => setAdding(true)}>
        +{' '}
        {team
          ? msg('加人（世界观或团队）', 'Add (world or team)')
          : msg('从世界观加人', 'Add from the world')}
      </button>
      {adding && (
        <CastDrawer
          world={world}
          library={library}
          project={project}
          update={update}
          onClose={() => setAdding(false)}
          team={team}
          teamAssets={teamAssets}
        />
      )}
    </div>
  );
}
