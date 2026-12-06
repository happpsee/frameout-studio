// In a team project's cast drawer: the team's published assets that are not in this world yet.
// Bringing one in copies it here at its current version and puts it in this episode's cast.
import { useEffect, useState } from 'react';
import { msg } from '../../i18n';
import {
  attempt,
  kindLabel,
  type World,
  type WorldAsset,
  type WorldLibrary,
} from '../world/world-library';
import { importTeamAsset } from './team-import';
import { teamAssets, type TeamVersion } from './team-library';
import { cover, Picture } from './TeamLibrary';
import type { Team } from './teams';

/** The team's assets at their newest versions; empty while loading, signed out or offline. */
export function useTeamAssets(teamId?: string) {
  const [assets, setAssets] = useState<TeamVersion[]>([]);
  useEffect(() => {
    if (!teamId) return;
    let live = true;
    const load = () =>
      teamAssets(teamId).then(
        next => live && setAssets(next),
        () => {},
      );
    void load();
    // Teammates publish while the user works: look again now and then, and on coming back.
    const timer = setInterval(load, 5 * 60_000);
    window.addEventListener('focus', load);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [teamId]);
  return assets;
}

export default function TeamCastSection(props: {
  team: Team;
  world: World;
  library: WorldLibrary;
  assets: TeamVersion[];
  onImported: (asset: WorldAsset) => void;
}) {
  const [busy, setBusy] = useState<string>();
  const here = new Set(
    props.library.assets
      .filter(asset => asset.worldId === props.world.id && asset.fromTeam?.teamId === props.team.id)
      .map(asset => asset.fromTeam!.assetId),
  );
  const left = props.assets.filter(version => !here.has(version.assetId));
  return (
    <section className="fo-team-cast">
      <h3>{msg(`团队「${props.team.name}」的资产`, `From ${props.team.name}`)}</h3>
      {!left.length && (
        <p className="fo-cast-world">
          {props.assets.length
            ? msg('团队的资产都已经引入了。', 'Everything the team published is here.')
            : msg(
                '团队还没发布资产，或者你还没登录帧外账号。',
                'The team has published nothing yet, or you are signed out.',
              )}
        </p>
      )}
      {left.map(version => (
        <div key={version.assetId} className="fo-cast-row">
          <label>
            <span className="fo-cast-face" style={{ width: 30, height: 30 }} aria-hidden="true">
              <Picture teamId={props.team.id} hash={cover(version)} />
            </span>
            <span>
              {version.content.name}
              <small className="is-faint">
                {' '}
                {kindLabel(version.content.kind)} ·{' '}
                {msg(`第 ${version.number} 版`, `v${version.number}`)}
              </small>
            </span>
          </label>
          <button
            type="button"
            disabled={busy === version.assetId}
            onClick={() => {
              setBusy(version.assetId);
              attempt(
                importTeamAsset(props.team.id, version, props.world.id)
                  .then(props.onImported)
                  .finally(() => setBusy(undefined)),
              );
            }}
          >
            {busy === version.assetId ? msg('正在引入…', 'Bringing in…') : msg('引入', 'Bring in')}
          </button>
        </div>
      ))}
    </section>
  );
}
