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
import { versionHistory } from './version-history';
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

function HistoryNote() {
  return (
    <p role="status">
      {msg(
        '部分历史记录使用了相同版号。项目只保存版号，无法区分同号记录。可去团队资产库逐条查看，切换时只能选择版号唯一的版本。',
        'Some older records share a version number. Projects only store that number. Review each record in the team library. You can only switch to a version with a unique number.',
      )}
    </p>
  );
}

function TeamVersionDialog({ asset, onClose }: { asset: WorldAsset; onClose: () => void }) {
  const pinned = asset.fromTeam!;
  const dialog = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<TeamVersion[]>();
  const [choice, setChoice] = useState<number>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  useEffect(() => {
    let live = true;
    assetVersions(pinned.teamId, pinned.assetId).then(
      list => {
        if (!live) return;
        setVersions(list);
        setChoice(undefined);
      },
      () => live && onClose(),
    );
    return () => {
      live = false;
    };
  }, [pinned.teamId, pinned.assetId, pinned.version, pinned.before, onClose]);
  const groups = versionHistory(versions ?? []);
  const current = groups.find(group => group.number === pinned.version);
  const unique = groups.filter(group => group.unique);
  const repeated = unique.length < groups.length;
  // Prefer a newer publication, otherwise offer a rollback only if its number is unambiguous.
  const newest = unique[0]?.number ?? pinned.version;
  const before = unique.find(group => group.number === pinned.before)?.number;
  const initial = newest > pinned.version ? newest : (before ?? newest);
  const target = choice ?? initial;
  const other = unique.find(group => group.number === target && target !== pinned.version)?.unique;
  const run = (change: Promise<unknown>) => {
    setBusy(true);
    attempt(
      change
        .finally(() => setBusy(false))
        .then(() => {
          if (dialog.current) onClose();
        }),
    );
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
      {repeated && <HistoryNote />}
      {current && (
        <div className="fo-team-compare">
          {current.unique ? (
            <Side
              title={msg(`现在用的：第 ${current.number} 版`, `In use: version ${current.number}`)}
              teamId={pinned.teamId}
              version={current.unique}
            />
          ) : (
            <p className="fo-team-side">
              {msg(
                `项目关联第 ${current.number} 版，无法确定具体是哪条记录。切换后无法退回此版。`,
                `This project uses version ${current.number}. The exact record is unknown, so you can't switch back to it later.`,
              )}
            </p>
          )}
          {other ? (
            <Side
              title={msg(`第 ${other.number} 版`, `Version ${other.number}`)}
              teamId={pinned.teamId}
              version={other}
            />
          ) : (
            <p className="is-faint">
              {repeated
                ? msg('没有选中可对比的版本。', 'No version selected for comparison.')
                : msg('团队还没有发布别的版本。', 'The team has no other version.')}
            </p>
          )}
        </div>
      )}
      {versions && versions.length > 1 && (
        <label className="fo-team-pick">
          {msg('对比', 'Compare with')}
          <select
            value={target}
            disabled={!unique.length}
            onChange={event => setChoice(Number(event.target.value))}
          >
            {groups.map(({ number, records, unique: version }) => (
              <option key={number} value={number} disabled={!version}>
                {msg(`第 ${number} 版`, `Version ${number}`)}
                {!version &&
                  msg(`（${records.length} 条同号记录）`, ` (${records.length} records)`)}
                {version && number === pinned.version && msg('（现在用的）', ' (in use)')}
                {version && number === pinned.before && msg('（之前用的）', ' (used before)')}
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
        {other && current && (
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
        createPortal(
          <TeamVersionDialog asset={asset} onClose={close} />,
          document.body,
          JSON.stringify([asset.id, asset.fromTeam.teamId, asset.fromTeam.assetId]),
        )}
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
