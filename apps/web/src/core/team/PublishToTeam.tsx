// 发布到团队, under an asset of the user's own world: each publish is a new version in the team's
// library, recorded with who and when; earlier versions stay as they were.
import { useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import { useWorldLibrary } from '../world/useWorldLibrary';
import type { WorldAsset } from '../world/world-library';
import { publishAsset } from './team-library';
import { subscribeTeams, teamsSnapshot, type MyTeam } from './teams';
import './teams.css';

function TeamRow({ team, asset }: { team: MyTeam; asset: WorldAsset }) {
  const library = useWorldLibrary();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const link = asset.publishedTo?.find(item => item.teamId === team.id);
  const world = library?.worlds.find(item => item.id === asset.worldId)?.name ?? '';
  const publish = () => {
    setBusy(true);
    setSaid('');
    publishAsset(team.id, asset, world)
      .then(
        made =>
          setSaid(
            msg(
              `已发布为第 ${made.number} 版，团队成员现在能看到。`,
              `Published as version ${made.number}; the team can see it now.`,
            ),
          ),
        (error: unknown) =>
          setSaid(error instanceof Error ? error.message : msg('没能发布', 'Could not publish')),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="fo-team-publish">
      <span>
        {link
          ? msg(
              `团队「${team.name}」里是第 ${link.version} 版`,
              `Version ${link.version} in ${team.name}`,
            )
          : msg(`还没发布到「${team.name}」`, `Not in ${team.name} yet`)}
      </span>
      <button type="button" className="fo-primary-button" disabled={busy} onClick={publish}>
        {busy
          ? msg('正在发布…', 'Publishing…')
          : link
            ? msg('发布新版本', 'Publish a new version')
            : msg('发布到团队', 'Publish to team')}
      </button>
      {said && <small role="status">{said}</small>}
    </div>
  );
}

/** Nothing for a user in no team, or with no team that lets them publish. */
export default function PublishToTeam({ asset }: { asset: WorldAsset }) {
  const teams = useSyncExternalStore(subscribeTeams, teamsSnapshot).filter(team => team.canPublish);
  if (!teams.length) return null;
  return (
    <div className="fo-team-publishing" aria-label={msg('发布到团队', 'Publish to a team')}>
      {teams.map(team => (
        <TeamRow key={team.id} team={team} asset={asset} />
      ))}
    </div>
  );
}
