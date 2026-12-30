// 世界观: the characters, props, scenes and styles a series shares, and the episodes (projects)
// set in each world. Opened from the project list.
import BookPlan from './BookPlan';
import WorldRecovery from './WorldRecovery';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import Icon from '../../ui/Icon';
import { creationFailure, createForOpen } from '../project/new-project';
import AssetDetail from './AssetDetail';
import { useMediaUrl } from './useMediaUrl';
import { useLibraryProblem, useWorldLibrary } from './useWorldLibrary';
import {
  ASSET_KINDS,
  createAsset,
  createWorld,
  kindLabel,
  updateWorld,
  type AssetKind,
  type World,
  type WorldAsset,
  attempt,
  reportProblem,
} from './world-library';
import { worldProjects, type WorldProject } from './world-projects';
import TeamLibrary from '../team/TeamLibrary';
import { subscribeTeams, teamsSnapshot, type MyTeam } from '../team/teams';
import './worlds.css';

function AssetTile({
  asset,
  selected,
  onSelect,
}: {
  asset: WorldAsset;
  selected: boolean;
  onSelect: () => void;
}) {
  const cover = asset.looks.flatMap(look => look.images)[0]?.mediaId;
  const url = useMediaUrl(cover);
  return (
    <button type="button" className="fo-world-tile" aria-pressed={selected} onClick={onSelect}>
      <span className="fo-world-tile-image">
        {url ? <img src={url} alt="" /> : <Icon name="image" />}
      </span>
      <strong>{asset.name}</strong>
      <span>
        {asset.looks.length > 1
          ? msg(`${asset.looks.length} 个造型`, `${asset.looks.length} looks`)
          : asset.aliases[0] || ' '}
      </span>
    </button>
  );
}

function NewWorld({ onCreated }: { onCreated: (world: World) => void }) {
  const [name, setName] = useState('');
  return (
    <form
      className="fo-world-new"
      onSubmit={event => {
        event.preventDefault();
        if (name.trim()) attempt(createWorld(name).then(world => (setName(''), onCreated(world))));
      }}
    >
      <input
        value={name}
        aria-label={msg('新世界观的名字', 'Name of the new world')}
        placeholder={msg('新世界观，比如：哈利波特宇宙', 'New world, e.g. Wizarding World')}
        onChange={event => setName(event.target.value)}
      />
      <button type="submit" disabled={!name.trim()}>
        <Icon name="plus" />
        <span className="fo-sr-only">{msg('新建', 'Create')}</span>
      </button>
    </form>
  );
}

/** The next part starts with the cast of the latest one: a series mostly keeps its people. */
const latestCast = (projects: WorldProject[]) =>
  projects.reduce<WorldProject | undefined>(
    (last, item) => (!last || item.updatedAt > last.updatedAt ? item : last),
    undefined,
  )?.cast ?? [];

/** A previous visit must not supply the next episode number or cast, even on A → B → A. */
function useEpisodes(id?: string) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ id: string; projects: WorldProject[] | null }>();
  useEffect(() => {
    setLoaded(undefined);
    if (!id) return;
    let current = true;
    void worldProjects(id).then(
      projects => current && setLoaded({ id, projects }),
      () => current && setLoaded({ id, projects: null }),
    );
    return () => {
      current = false;
    };
  }, [id, attempt]);
  const projects = loaded?.id === id ? loaded?.projects : undefined;
  return { projects, retry: () => setAttempt(value => value + 1) };
}

function Episodes({
  world,
  projects,
  refresh,
  onOpenProject,
}: {
  world: World;
  projects: WorldProject[] | null | undefined;
  refresh: () => void;
  onOpenProject: (id: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [planning, setPlanning] = useState(false);
  const next = () => {
    if (!projects) return;
    const title = msg(
      `${world.name} · 第 ${projects.length + 1} 集`,
      `${world.name} · Part ${projects.length + 1}`,
    );
    const id = createForOpen(title, { id: world.id, cast: latestCast(projects) });
    setFailed(!id);
    if (id) onOpenProject(id);
  };
  return (
    <div
      className="fo-world-episodes"
      aria-label={msg('这个世界观里的项目', 'Projects in this world')}
      aria-busy={projects === undefined}
    >
      {projects === null && (
        <span role="alert">
          {msg(
            '剧集读取失败，请再次选择当前世界观重试。',
            'Could not load episodes. Select this world again to retry.',
          )}
        </span>
      )}
      {failed && <span role="alert">{creationFailure()}</span>}
      {projects?.map(project => (
        <button key={project.id} type="button" onClick={() => onOpenProject(project.id)}>
          {project.title}
        </button>
      ))}
      <button type="button" className="is-dashed" disabled={!projects} onClick={next}>
        + {msg('新的一集', 'New part')}
      </button>
      <button
        type="button"
        className="is-dashed"
        disabled={!projects}
        onClick={() => setPlanning(true)}
      >
        {msg('整部导入，按集分好', 'Plan a whole book')}
      </button>
      {planning && projects && (
        <BookPlan
          worldName={world.name}
          existing={projects.length}
          world={{ id: world.id, cast: latestCast(projects) }}
          onDone={onOpenProject}
          onClose={changed => {
            setPlanning(false);
            if (changed) refresh();
          }}
        />
      )}
    </div>
  );
}

/** The libraries of the user's teams, under their own worlds. */
function TeamLibraries(props: {
  teams: MyTeam[];
  chosen?: string;
  onChoose: (id: string) => void;
}) {
  if (!props.teams.length) return null;
  return (
    <>
      <h2 className="fo-worlds-list-head">{msg('团队资产库', 'Team libraries')}</h2>
      {props.teams.map(item => (
        <button
          key={item.id}
          type="button"
          aria-pressed={item.id === props.chosen}
          onClick={() => props.onChoose(item.id)}
        >
          <strong>{item.name}</strong>
          <span>
            {item.canPublish
              ? msg('你能发布', 'You can publish')
              : msg('只能引入', 'Bring in only')}
          </span>
        </button>
      ))}
    </>
  );
}

/** A change that could not be saved, until dismissed. */
function Problem() {
  const problem = useLibraryProblem();
  if (!problem) return null;
  return (
    <p className="fo-worlds-problem" role="alert">
      {problem}
      <button type="button" aria-label={msg('知道了', 'Dismiss')} onClick={() => reportProblem()}>
        <Icon name="x" />
      </button>
    </p>
  );
}

function EmptyWorlds() {
  return (
    <section className="fo-worlds-empty">
      <h1>
        {msg(
          '把人物、道具和场景放进世界观，每一集都能用',
          'Keep characters, props and places in a world, for every part of a series',
        )}
      </h1>
      <p>
        {msg(
          '同一个人物在第二集、第三集，甚至另一部片子里出场时，不用再找参考图、复制设定：写镜头时写他的名字，帧外会带上他的设定图。',
          'When a character comes back in another part, there is no need to find the pictures again: name them in a shot and FRAMEOUT sends their sheet.',
        )}
      </p>
    </section>
  );
}

export default function WorldsPage({ onOpenProject }: { onOpenProject: (id: string) => void }) {
  const library = useWorldLibrary();
  const [worldId, setWorldId] = useState<string>();
  const [kind, setKind] = useState<AssetKind>('character');
  const [assetId, setAssetId] = useState<string>();
  const upload = useRef<HTMLInputElement>(null);
  const teams = useSyncExternalStore(subscribeTeams, teamsSnapshot);
  const [teamId, setTeamId] = useState<string>();
  const team = teams.find(item => item.id === teamId);
  const world = library?.damaged
    ? undefined
    : (library?.worlds.find(item => item.id === worldId) ?? library?.worlds[0]);
  const { projects, retry } = useEpisodes(team ? undefined : world?.id);
  if (!library || library.damaged) return <WorldRecovery damaged={!!library?.damaged} />;
  const assets = library.assets.filter(asset => asset.worldId === world?.id);
  const shown = assets.filter(asset => asset.kind === kind);
  const asset = shown.find(item => item.id === assetId) ?? shown[0];
  return (
    <main className="fo-worlds">
      <Problem />
      <aside className="fo-worlds-list" aria-label={msg('世界观', 'Worlds')}>
        {library.worlds.map(item => (
          <button
            key={item.id}
            type="button"
            aria-pressed={!team && item.id === world?.id}
            onClick={() => {
              if (item.id === world?.id && projects === null) retry();
              setWorldId(item.id);
              setTeamId(undefined);
            }}
          >
            <strong>{item.name}</strong>
            <span>
              {msg(
                `${library.assets.filter(a => a.worldId === item.id).length} 个资产`,
                `${library.assets.filter(a => a.worldId === item.id).length} assets`,
              )}
            </span>
          </button>
        ))}
        <NewWorld onCreated={created => (setWorldId(created.id), setTeamId(undefined))} />
        <TeamLibraries teams={teams} chosen={team?.id} onChoose={setTeamId} />
      </aside>
      {team ? (
        <TeamLibrary team={team} />
      ) : !world ? (
        <EmptyWorlds />
      ) : (
        <section className="fo-worlds-main">
          <header className="fo-worlds-head">
            <input
              key={world.id}
              className="fo-world-title"
              aria-label={msg('世界观名字', 'World name')}
              defaultValue={world.name}
              onBlur={event => attempt(updateWorld(world.id, { name: event.target.value }))}
            />
            <Episodes
              key={`episodes-${world.id}`}
              world={world}
              projects={projects}
              refresh={retry}
              onOpenProject={onOpenProject}
            />
          </header>
          <label className="fo-world-field">
            <span>
              {msg(
                '世界设定（每个镜头都会带上，比如年代、规则、基调）',
                'World rules (sent with every shot)',
              )}
            </span>
            <textarea
              key={world.id}
              rows={2}
              defaultValue={world.setting}
              onBlur={event => attempt(updateWorld(world.id, { setting: event.target.value }))}
            />
          </label>
          <div className="fo-world-kinds" role="tablist">
            {ASSET_KINDS.map(item => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={item === kind}
                onClick={() => setKind(item)}
              >
                {kindLabel(item)} <span>{assets.filter(a => a.kind === item).length}</span>
              </button>
            ))}
          </div>
          <div className="fo-worlds-body">
            <div className="fo-world-grid">
              {shown.map(item => (
                <AssetTile
                  key={item.id}
                  asset={item}
                  selected={item.id === asset?.id}
                  onSelect={() => setAssetId(item.id)}
                />
              ))}
              <button
                type="button"
                className="fo-world-tile is-new"
                onClick={() => upload.current?.click()}
              >
                <span className="fo-world-tile-image">
                  <Icon name="plus" />
                </span>
                <strong>
                  {msg(`新${kindLabel(kind)}`, `New ${kindLabel(kind).toLowerCase()}`)}
                </strong>
                <span>{msg('从一张图片开始', 'Start from a picture')}</span>
              </button>
              <input
                ref={upload}
                type="file"
                accept="image/*"
                hidden
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file)
                    attempt(
                      createAsset(world.id, kind, file.name.replace(/\.[^.]+$/, ''), file).then(
                        created => setAssetId(created.id),
                      ),
                    );
                }}
              />
            </div>
            {asset && projects && (
              <AssetDetail
                asset={asset}
                projects={projects}
                onRemoved={() => setAssetId(undefined)}
              />
            )}
          </div>
        </section>
      )}
    </main>
  );
}
