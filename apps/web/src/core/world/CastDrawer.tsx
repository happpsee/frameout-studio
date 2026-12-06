// Picks this episode's cast from its world: tick who appears, and in which look.
import { msg } from '../../i18n';
import type { ProjectState, UpdateProject } from '../../types';
import Icon from '../../ui/Icon';
import { Face } from './CastStrip';
import { ASSET_KINDS, kindLabel, type World, type WorldLibrary } from './world-library';
import TeamCastSection from '../team/TeamCastSection';
import type { TeamVersion } from '../team/team-library';
import type { Team } from '../team/teams';

export default function CastDrawer({
  world,
  library,
  project,
  update,
  onClose,
  team,
  teamAssets = [],
}: {
  world: World;
  library: WorldLibrary;
  project: ProjectState;
  update: UpdateProject;
  onClose: () => void;
  /** A team project's team: its published assets can be brought in. */
  team?: Team;
  teamAssets?: TeamVersion[];
}) {
  const cast = project.world?.cast ?? [];
  const assets = library.assets.filter(asset => asset.worldId === world.id);
  const setCast = (assetId: string, lookId: string | null) =>
    update(draft => {
      if (!draft.world) return;
      const rest = draft.world.cast.filter(entry => entry.assetId !== assetId);
      draft.world.cast = lookId ? [...rest, { assetId, lookId }] : rest;
    });
  return (
    <aside
      className="fo-cast-drawer"
      aria-label={msg(`从「${world.name}」加到本集`, `Add from ${world.name}`)}
    >
      <header>
        <strong>{msg(`从「${world.name}」加到本集`, `Add from ${world.name}`)}</strong>
        <button type="button" aria-label={msg('关闭', 'Close')} onClick={onClose}>
          <Icon name="x" />
        </button>
      </header>
      {!assets.length && !team && (
        <p className="fo-cast-world">
          {msg(
            '这个世界观里还没有人物和道具：到项目列表的「世界观」里添加。',
            'This world has no assets yet: add them under Worlds in the project list.',
          )}
        </p>
      )}
      {ASSET_KINDS.map(kind => {
        const ofKind = assets.filter(asset => asset.kind === kind);
        if (!ofKind.length) return null;
        return (
          <section key={kind}>
            <h3>{kindLabel(kind)}</h3>
            {ofKind.map(asset => {
              const entry = cast.find(item => item.assetId === asset.id);
              const look = asset.looks.find(item => item.id === entry?.lookId) ?? asset.looks[0];
              return (
                <div key={asset.id} className="fo-cast-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={Boolean(entry)}
                      onChange={event => setCast(asset.id, event.target.checked ? look.id : null)}
                    />
                    <Face hit={{ asset, look }} size={30} />
                    <span>{asset.name}</span>
                  </label>
                  {asset.looks.length > 1 && (
                    <select
                      aria-label={msg(`${asset.name}的造型`, `${asset.name}’s look`)}
                      value={look.id}
                      onChange={event => setCast(asset.id, event.target.value)}
                    >
                      {asset.looks.map(item => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
      {team && (
        <TeamCastSection
          team={team}
          world={world}
          library={library}
          assets={teamAssets}
          onImported={asset => setCast(asset.id, asset.looks[0].id)}
        />
      )}
      <button type="button" className="fo-cast-done" onClick={onClose}>
        {msg('完成', 'Done')}
      </button>
    </aside>
  );
}
