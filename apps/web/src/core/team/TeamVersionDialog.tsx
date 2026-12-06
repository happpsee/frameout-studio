// A team asset in the cast: which version this project uses, and when the team has published a
// newer one, the two side by side before deciding. Switching can be undone; keeping a copy as
// one's own ends the link.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { msg } from '../../i18n';
import Icon from '../../ui/Icon';
import { closeOnBackdropClick } from '../../ui/dialog';
import { attempt, type WorldAsset } from '../world/world-library';
import { assetVersions, type TeamVersion } from './team-library';
import { keepAsOwn, switchTeamVersion } from './team-import';
import { useTeamAssets } from './TeamCastSection';
import { useWhen, VersionView } from './TeamLibrary';
import './teams.css';

function Side({ title, teamId, version }: { title: string; teamId: string; version: TeamVersion }) {
  const when = useWhen();
  return (
    <section className="fo-team-side" aria-label={title}>
      <h3>{title}</h3>
      <small className="is-faint">
        {version.publishedBy} · {when(version.publishedAt)}
      </small>
      <VersionView key={version.number} teamId={teamId} version={version} />
    </section>
  );
}

function TeamVersionDialog({ asset, onClose }: { asset: WorldAsset; onClose: () => void }) {
  const pinned = asset.fromTeam!;
  const dialog = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<TeamVersion[]>();
  const [target, setTarget] = useState<number>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  useEffect(() => {
    assetVersions(pinned.teamId, pinned.assetId).then(list => {
      setVersions(list);
      // A newer version first; else the one it was switched from, to go back to.
      const newest = list[0]?.number ?? pinned.version;
      setTarget(newest > pinned.version ? newest : (pinned.before ?? pinned.version));
    }, onClose);
  }, [pinned.teamId, pinned.assetId, pinned.version, pinned.before, onClose]);
  const current = versions?.find(item => item.number === pinned.version);
  const other = versions?.find(item => item.number === target);
  const run = (change: Promise<unknown>) => {
    setBusy(true);
    attempt(change.then(onClose).finally(() => setBusy(false)));
  };
  return (
    <dialog
      ref={dialog}
      className="fo-team-version-dialog"
      aria-label={msg(`${asset.name}的团队版本`, `Team versions of ${asset.name}`)}
      onClose={onClose}
      onClick={closeOnBackdropClick(onClose)}
    >
      <header>
        <h2>{msg(`${asset.name} · 团队版本`, `${asset.name} · team versions`)}</h2>
        <button
          type="button"
          className="fo-icon-button"
          aria-label={msg('关闭', 'Close')}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      {versions && current && (
        <div className="fo-team-compare">
          <Side
            title={msg(`现在用的：第 ${current.number} 版`, `In use: version ${current.number}`)}
            teamId={pinned.teamId}
            version={current}
          />
          {other && other.number !== current.number ? (
            <Side
              title={msg(`第 ${other.number} 版`, `Version ${other.number}`)}
              teamId={pinned.teamId}
              version={other}
            />
          ) : (
            <p className="is-faint">
              {msg('团队还没有发布别的版本。', 'The team has no other version.')}
            </p>
          )}
        </div>
      )}
      {versions && versions.length > 1 && (
        <label className="fo-team-pick">
          {msg('对比', 'Compare with')}
          <select value={target} onChange={event => setTarget(Number(event.target.value))}>
            {versions.map(item => (
              <option key={item.number} value={item.number}>
                {msg(`第 ${item.number} 版`, `Version ${item.number}`)}
                {item.number === pinned.version ? msg('（现在用的）', ' (in use)') : ''}
                {item.number === pinned.before ? msg('（之前用的）', ' (used before)') : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      <footer>
        <button type="button" disabled={busy} onClick={() => run(keepAsOwn(asset.id))}>
          {msg('复制一份，自己改', 'Keep a copy of my own')}
        </button>
        <small className="is-faint">
          {msg(
            '复制后它就是你自己的，可以随便改，不再提示团队的新版本。',
            'It becomes yours to change, and team versions are no longer offered.',
          )}
        </small>
        <button type="button" onClick={onClose}>
          {msg('先不换', 'Keep this one')}
        </button>
        {other && current && other.number !== current.number && (
          <button
            type="button"
            className="fo-primary-button"
            disabled={busy}
            onClick={() => run(switchTeamVersion(asset.id, other))}
          >
            {busy
              ? msg('正在换…', 'Switching…')
              : other.number === pinned.before && other.number < current.number
                ? msg(`退回第 ${other.number} 版`, `Go back to version ${other.number}`)
                : msg(`换成第 ${other.number} 版`, `Use version ${other.number}`)}
          </button>
        )}
      </footer>
    </dialog>
  );
}

/** On a cast chip: the version in use, and "有新版本" when the team has a newer one. */
export function TeamBadge({ asset, newest }: { asset: WorldAsset; newest?: number }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (!asset.fromTeam) return null;
  const newer = newest !== undefined && newest > asset.fromTeam.version;
  return (
    <>
      <button
        type="button"
        className={`fo-team-badge${newer ? ' is-new' : ''}`}
        title={msg('看团队版本', 'Team versions')}
        onClick={() => setOpen(true)}
      >
        {newer
          ? msg('有新版本', 'New version')
          : msg(`第 ${asset.fromTeam.version} 版`, `v${asset.fromTeam.version}`)}
      </button>
      {open &&
        // Out of the cast chip, whose own button rules would shrink the dialog's buttons.
        createPortal(<TeamVersionDialog asset={asset} onClose={close} />, document.body)}
    </>
  );
}

/** Above a team copy in the world page: why it cannot be edited, and its versions. */
export function TeamPinned({ asset }: { asset: WorldAsset }) {
  const latest = useTeamAssets(asset.fromTeam?.teamId);
  if (!asset.fromTeam) return null;
  const newest = latest.find(version => version.assetId === asset.fromTeam?.assetId)?.number;
  return (
    <p className="fo-team-pinned">
      {msg(
        '这是从团队引入的，固定在这个版本。要自己改，点版本，选“复制一份，自己改”。',
        'Brought in from a team and fixed at this version. To change it, open the version and keep a copy of your own.',
      )}
      <TeamBadge asset={asset} newest={newest} />
    </p>
  );
}
