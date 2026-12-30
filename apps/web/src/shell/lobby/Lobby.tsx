import IndexFailure from '../../core/project/IndexFailure';
import { msg } from '../../i18n';
import { useCallback, useEffect, useState } from 'react';
import { creationFailure, createForOpen } from '../../core/project/new-project';
import { studioExamples, type StudioExample, bindExampleRequest } from '../misc/examples';
import {
  type ProjectSummary,
  deleteProject,
  listDeletedProjects,
  listProjects,
  purgeDeletedProjects,
  renameProject,
  restoreDeletedProject,
  subscribeProjects,
} from '../../core/project/projects';
import { DeleteDialog, RenameDialog, TrashDialog } from './LobbyDialogs';
import LobbyHeader, { type LobbySection } from './LobbyHeader';
import WorldsPage from '../../core/world/WorldsPage';
import TeamsPage from '../../core/team/TeamsPage';
import ReviewInbox from './ReviewInbox';
import UsageReport from './UsageReport';
import ProjectCard, { ExampleCard, NewProjectCard } from './ProjectCard';
import ProjectsToolbar, { type Filter } from './ProjectsToolbar';
import NewProjectDialog from './NewProjectDialog';
import type { Team } from '../../core/team/teams';
import { ALL, OwnerSwitch, ownerOf, useOwners, type Owner } from './ProjectOwners';
import { daysLeft, matchingProjects, projectStage } from './format';
import '../../styles/lobby.css';

interface LobbyProps {
  onOpenReview?: (projectId: string, shotId: string) => void;
  onOpenProject: (id: string) => void;
  onShowIntro: () => void;
}

type Pending =
  | { kind: 'rename' | 'delete'; project: ProjectSummary }
  | { kind: 'trash' | 'usage' | 'reviews' | 'new' };

/** Lists stay in sync with the store; removed projects are purged once on entry. */
function useProjectLists() {
  const [projects, setProjects] = useState<ProjectSummary[]>(listProjects);
  const [deleted, setDeleted] = useState<ProjectSummary[]>(listDeletedProjects);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(() => {
    setProjects(listProjects());
    setDeleted(listDeletedProjects());
  }, []);
  const cleanup = useCallback(() => {
    try {
      purgeDeletedProjects();
      refresh();
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [refresh]);
  useEffect(() => {
    cleanup();
    return subscribeProjects(refresh);
  }, [cleanup, refresh]);
  return { projects, deleted, refresh, retryCleanup: failed ? cleanup : undefined };
}

/** The current time, refreshed every minute so "x 分钟前" stays true. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export default function Lobby({ onOpenProject, onShowIntro, onOpenReview }: LobbyProps) {
  const { projects, deleted, refresh, retryCleanup } = useProjectLists();
  const now = useNow();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [owner, setOwner] = useState<Owner>(ALL);
  const teams = useOwners(projects);
  const [pending, setPending] = useState<Pending | null>(null);
  const [section, setSection] = useState<LobbySection>('projects');
  // Filters belong to the project grid. From Teams and Worlds search the whole library.
  const inProjects = section === 'projects';
  const scoped =
    inProjects && owner !== ALL ? projects.filter(p => ownerOf(p) === owner) : projects;
  const matches = matchingProjects(scoped, query);
  const counts: Record<Filter, number> = { all: matches.length, film: 0, material: 0, blank: 0 };
  for (const project of matches) counts[projectStage(project)]++;
  const visible =
    inProjects && filter !== 'all'
      ? matches.filter(project => projectStage(project) === filter)
      : matches;

  const [exampleFailed, setExampleFailed] = useState(false);
  const create = (example?: StudioExample, team?: Team) => {
    const id = createForOpen(example?.name, undefined, team);
    setExampleFailed(!id && !!example);
    if (!id) return false;
    if (example) bindExampleRequest(id, example.id);
    onOpenProject(id);
    return true;
  };
  const closeDialog = () => setPending(null);

  return (
    <div className="fo-studio fo-lobby">
      <LobbyHeader
        onOpenProject={onOpenProject}
        query={query}
        onQueryChange={setQuery}
        results={visible}
        now={now}
        deletedCount={deleted.length}
        onShowIntro={onShowIntro}
        onShowTrash={() => setPending({ kind: 'trash' })}
        section={section}
        onSection={setSection}
      />
      <IndexFailure />
      {retryCleanup && deleted.some(p => !daysLeft(p.deletedAt ?? now, now)) && (
        <div className="fo-save-conflict" role="alert">
          <span>
            {msg(
              '无法清理到期项目。请检查浏览器的存储权限和剩余空间后重试。',
              'Could not remove expired projects. Check browser storage permissions and free space, then try again.',
            )}
          </span>
          <button type="button" onClick={retryCleanup}>
            {msg('重试清理', 'Retry cleanup')}
          </button>
        </div>
      )}
      {exampleFailed && inProjects && !projects.length && (
        <div className="fo-save-conflict" role="alert">
          {creationFailure()}
        </div>
      )}
      {section === 'teams' ? (
        <TeamsPage />
      ) : section === 'worlds' ? (
        <WorldsPage onOpenProject={onOpenProject} />
      ) : (
        <main className="fo-lobby-main">
          <ProjectsToolbar
            title={
              teams.length > 0 ? (
                <OwnerSwitch owner={owner} teams={teams} projects={projects} onOwner={setOwner} />
              ) : (
                msg('全部项目', 'All projects')
              )
            }
            filter={filter}
            onFilter={setFilter}
            counts={counts}
            empty={!projects.length}
            onReviews={() => setPending({ kind: 'reviews' })}
            onUsage={() => setPending({ kind: 'usage' })}
          />
          {projects.length && !visible.length ? (
            <div className="fo-lobby-no-match" role="status">
              <p>
                {query.trim()
                  ? msg(
                      `没有符合「${query.trim()}」的项目。`,
                      `No projects match “${query.trim()}”.`,
                    )
                  : msg('这一类还没有项目。', 'No projects match this filter.')}
              </p>
              <button
                type="button"
                className="fo-text-button"
                onClick={() => {
                  setQuery('');
                  setFilter('all');
                  setOwner(ALL);
                }}
              >
                {msg('显示全部项目', 'Show all projects')}
              </button>
            </div>
          ) : (
            <ul className="fo-lobby-grid" aria-label={msg('项目', 'Projects')}>
              <NewProjectCard onCreate={() => setPending({ kind: 'new' })} />
              {visible.map((project, index) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  index={index + 1}
                  now={now}
                  onOpen={onOpenProject}
                  onManage={setPending}
                />
              ))}
              {!projects.length &&
                studioExamples().map(example => (
                  <ExampleCard key={example.id} example={example} onOpen={() => create(example)} />
                ))}
            </ul>
          )}
        </main>
      )}
      {pending?.kind === 'new' && (
        <NewProjectDialog
          initial={owner}
          onCreate={team => create(undefined, team)}
          onClose={closeDialog}
        />
      )}
      <ProjectDialogs
        pending={pending}
        onClose={closeDialog}
        onOpen={onOpenReview ?? onOpenProject}
        deleted={deleted}
        now={now}
        refresh={refresh}
      />
    </div>
  );
}

function ProjectDialogs({
  pending,
  onClose,
  onOpen,
  deleted,
  now,
  refresh,
}: {
  pending: Pending | null;
  onClose: () => void;
  onOpen: (projectId: string, shotId: string) => void;
  deleted: ProjectSummary[];
  now: number;
  refresh: () => void;
}) {
  return (
    <>
      {pending?.kind === 'rename' && (
        <RenameDialog
          project={pending.project}
          onRename={title => {
            renameProject(pending.project.id, title);
            refresh();
          }}
          onClose={onClose}
        />
      )}
      {pending?.kind === 'reviews' && <ReviewInbox close={onClose} open={onOpen} />}
      {pending?.kind === 'usage' && <UsageReport close={onClose} />}
      {pending?.kind === 'delete' && (
        <DeleteDialog
          project={pending.project}
          onDelete={() => {
            deleteProject(pending.project.id);
            refresh();
          }}
          onClose={onClose}
        />
      )}
      {pending?.kind === 'trash' && (
        <TrashDialog
          projects={deleted}
          now={now}
          onRestore={id => {
            restoreDeletedProject(id);
            refresh();
          }}
          onClose={onClose}
        />
      )}
    </>
  );
}
