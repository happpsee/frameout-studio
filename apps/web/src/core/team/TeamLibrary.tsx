// A team's asset library on the world page: what members published, each at its newest version,
// with every earlier version kept and shown with who published it and when.
import { useEffect, useState } from 'react';
import { msg, useLocale } from '../../i18n';
import Icon from '../../ui/Icon';
import { ASSET_KINDS, kindLabel, type AssetKind } from '../world/world-library';
import { assetVersions, teamAssets, teamPicture, type TeamVersion } from './team-library';
import type { MyTeam } from './teams';
import { versionHistory } from './version-history';
import './teams.css';

/** A displayable address for a team picture, released when no longer shown. */
export function useTeamPicture(teamId: string, hash?: string) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    setUrl('');
    if (!hash) return;
    let live = true;
    let src = '';
    teamPicture(teamId, hash).then(
      blob => live && setUrl((src = URL.createObjectURL(blob))),
      () => {},
    );
    return () => {
      live = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [teamId, hash]);
  return url;
}

export function Picture({ teamId, hash }: { teamId: string; hash?: string }) {
  const url = useTeamPicture(teamId, hash);
  return url ? <img src={url} alt="" /> : <Icon name="image" />;
}

export const cover = (version: TeamVersion) =>
  version.content.looks.flatMap(look => look.images)[0]?.hash;

export function useWhen() {
  const locale = useLocale();
  return (iso: string) =>
    new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

/** One version, read-only: its looks with their pictures and what is written about it. */
export function VersionView({ teamId, version }: { teamId: string; version: TeamVersion }) {
  const [lookId, setLookId] = useState<string>();
  const { content } = version;
  const look = content.looks.find(item => item.id === lookId) ?? content.looks[0];
  return (
    <>
      <p className="fo-world-field">
        <span>{msg('设定', 'Description')}</span>
        {content.description || '—'}
        {content.aliases.length > 0 && (
          <span>
            {msg(`别名：${content.aliases.join('、')}`, `Also: ${content.aliases.join(', ')}`)}
          </span>
        )}
      </p>
      {content.looks.length > 1 && (
        <div className="fo-world-looks" role="tablist" aria-label={msg('造型', 'Looks')}>
          {content.looks.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === look.id}
              onClick={() => setLookId(item.id)}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
      <div className="fo-world-sheet">
        {look.images.map(image => (
          <span key={image.hash + image.view} className="fo-world-slot">
            <Picture teamId={teamId} hash={image.hash} />
            {image.view && <span className="fo-world-slot-label">{image.view}</span>}
          </span>
        ))}
      </div>
      {look.description && <p className="is-faint">{look.description}</p>}
    </>
  );
}

function AssetVersions({ teamId, latest }: { teamId: string; latest: TeamVersion }) {
  const when = useWhen();
  const [versions, setVersions] = useState<TeamVersion[]>([latest]);
  const [selected, setSelected] = useState<string>();
  useEffect(() => {
    let live = true;
    assetVersions(teamId, latest.assetId).then(
      list => {
        if (live && list.length) setVersions(list);
      },
      () => {}, // The newest version is already available from the library.
    );
    return () => {
      live = false;
    };
  }, [teamId, latest]);
  const rows = versionHistory(versions).flatMap(({ number, records }) =>
    records.map((item, index) => ({
      item,
      key: `${number}-${index}`,
      label:
        records.length === 1
          ? msg(`第 ${number} 版`, `Version ${number}`)
          : msg(
              `第 ${number} 版 · 同号记录 ${index + 1}/${records.length}`,
              `Version ${number} · Record ${index + 1} of ${records.length}`,
            ),
    })),
  );
  const row = rows.find(item => item.key === selected) ?? rows[0];
  const shown = row.item;
  return (
    <section className="fo-world-detail" aria-label={latest.content.name}>
      <div className="fo-world-detail-head">
        <strong className="fo-world-name">{shown.content.name}</strong>
        <span className="is-faint">
          {kindLabel(shown.content.kind)}
          {shown.content.world && ` · ${shown.content.world}`}
        </span>
      </div>
      <VersionView key={row.key} teamId={teamId} version={shown} />
      <ol className="fo-team-versions" aria-label={msg('版本', 'Versions')}>
        {rows.map(({ item, key, label }) => (
          <li key={key}>
            <button type="button" aria-pressed={key === row.key} onClick={() => setSelected(key)}>
              <strong>{label}</strong>
              <span>
                {item.publishedBy} · {when(item.publishedAt)}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function TeamLibrary({ team }: { team: MyTeam }) {
  return <Library key={team.id} team={team} />;
}

function Library({ team }: { team: MyTeam }) {
  const [assets, setAssets] = useState<TeamVersion[]>();
  const [error, setError] = useState('');
  const [kind, setKind] = useState<AssetKind>('character');
  const [assetId, setAssetId] = useState<string>();
  useEffect(() => {
    let live = true;
    teamAssets(team.id).then(
      next => live && setAssets(next),
      (e: unknown) => live && setError(e instanceof Error ? e.message : ''),
    );
    return () => {
      live = false;
    };
  }, [team.id]);
  const shown = (assets ?? []).filter(item => item.content.kind === kind);
  const asset = shown.find(item => item.assetId === assetId) ?? shown[0];
  return (
    <section className="fo-worlds-main" aria-busy={!assets}>
      <header className="fo-worlds-head">
        <h1 className="fo-world-title">{msg(`${team.name}的资产库`, `${team.name} library`)}</h1>
      </header>
      <p className="is-faint">
        {msg(
          '团队成员发布的人物、物品、场景和风格。每次发布都是新版本，旧版本保留不变。在团队项目里可以把它们引入本集。',
          'What members published. Each publish is a new version; earlier ones stay as they were. Bring them into a team project’s cast.',
        )}
      </p>
      {error && <small role="alert">{error}</small>}
      <div className="fo-world-kinds" role="tablist">
        {ASSET_KINDS.map(item => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={item === kind}
            onClick={() => setKind(item)}
          >
            {kindLabel(item)}{' '}
            <span>{(assets ?? []).filter(a => a.content.kind === item).length}</span>
          </button>
        ))}
      </div>
      <div className="fo-worlds-body">
        <div className="fo-world-grid">
          {shown.map(item => (
            <button
              key={item.assetId}
              type="button"
              className="fo-world-tile"
              aria-pressed={item.assetId === asset?.assetId}
              onClick={() => setAssetId(item.assetId)}
            >
              <span className="fo-world-tile-image">
                <Picture teamId={team.id} hash={cover(item)} />
              </span>
              <strong>{item.content.name}</strong>
              <span>{msg(`第 ${item.number} 版`, `Version ${item.number}`)}</span>
            </button>
          ))}
          {assets && !shown.length && (
            <p className="is-faint">
              {msg(
                `团队还没发布${kindLabel(kind)}。在自己的世界观里打开一个资产，点“发布到团队”。`,
                'Nothing published here yet. Open an asset in your own world and publish it to the team.',
              )}
            </p>
          )}
        </div>
        {asset && <AssetVersions key={asset.assetId} teamId={team.id} latest={asset} />}
      </div>
    </section>
  );
}
