import { displayProjectTitle } from '../../core/project/project';
import { msg } from '../../i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { studioExamples, type StudioExample, requestExample } from '../misc/examples';
import {
  type ProjectSummary,
  createProject,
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
import ReviewInbox from './ReviewInbox';
import UsageReport from './UsageReport';
import ProjectCard, { ExampleCard, NewProjectCard } from './ProjectCard';
import { type ProjectStage, projectStage } from './format';
import '../../styles/lobby.css';

interface LobbyProps {
  onOpenReview?: (projectId: string, shotId: string) => void;
  onOpenProject: (id: string) => void;
  onShowIntro: () => void;
}

type Filter = 'all' | ProjectStage;
const projectFilters = (): { id: Filter; label: string }[] => [
  { id: 'all', label: msg('全部', 'All') },
  { id: 'film', label: msg('有成片', 'With a sequence') },
  { id: 'material', label: msg('只有素材', 'Assets only') },
  { id: 'blank', label: msg('空白', 'Empty') },
];

type Pending =
  { kind: 'rename' | 'delete'; project: ProjectSummary } | { kind: 'trash' | 'usage' | 'reviews' };

/** Lists stay in sync with the store; removed projects are purged once on entry. */
function useProjectLists() {
  const [projects, setProjects] = useState<ProjectSummary[]>(listProjects);
  const [deleted, setDeleted] = useState<ProjectSummary[]>(listDeletedProjects);
  const refresh = useCallback(() => {
    setProjects(listProjects());
    setDeleted(listDeletedProjects());
  }, []);
  useEffect(() => {
    purgeDeletedProjects();
    refresh();
    return subscribeProjects(refresh);
  }, [refresh]);
  return { projects, deleted, refresh };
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
  const { projects, deleted, refresh } = useProjectLists();
  const now = useNow();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [pending, setPending] = useState<Pending | null>(null);
  const [section, setSection] = useState<LobbySection>('projects');
  const searchRef = useRef<HTMLInputElement>(null);

  const counts = useMemo(() => {
    const result: Record<Filter, number> = { all: projects.length, film: 0, material: 0, blank: 0 };
    for (const project of projects) result[projectStage(project)]++;
    return result;
  }, [projects]);
  const needle = query.trim().toLocaleLowerCase();
  const visible = projects.filter(
    project =>
      (filter === 'all' || projectStage(project) === filter) &&
      (!needle || displayProjectTitle(project.title).toLocaleLowerCase().includes(needle)),
  );

  const create = (title?: string) => onOpenProject(createProject(title).id);
  const startExample = (example: StudioExample) => {
    requestExample(example.id);
    create(example.name);
  };
  const closeDialog = () => setPending(null);

  return (
    <div className="fo-studio fo-lobby">
      <LobbyHeader
        onOpenProject={onOpenProject}
        query={query}
        onQueryChange={setQuery}
        searchRef={searchRef}
        deletedCount={deleted.length}
        onShowIntro={onShowIntro}
        onShowTrash={() => setPending({ kind: 'trash' })}
        section={section}
        onSection={setSection}
      />
      {section === 'worlds' ? (
        <WorldsPage onOpenProject={onOpenProject} />
      ) : (
        <main className="fo-lobby-main">
          <div className="fo-lobby-toolbar">
            <h1>{msg('全部项目', 'All projects')}</h1>
            <div
              className="fo-lobby-filters"
              role="group"
              aria-label={msg('按状态筛选', 'Filter by status')}
            >
              {projectFilters().map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={filter === id}
                  onClick={() => setFilter(id)}
                >
                  {label}
                  <span>{counts[id]}</span>
                </button>
              ))}
            </div>
            <span className="fo-lobby-sort">
              {projects.length
                ? msg('按最近更新排序', 'Recently updated first')
                : msg(
                    '还没有项目：新建一个，或者打开示例试试',
                    'Create your first project or explore an example.',
                  )}
            </span>
            <button
              type="button"
              className="fo-text-button"
              onClick={() => setPending({ kind: 'reviews' })}
            >
              {msg('审片待办', 'Review inbox')}
            </button>
            <button
              type="button"
              className="fo-text-button"
              onClick={() => setPending({ kind: 'usage' })}
            >
              {msg('生成用量', 'Generation usage')}
            </button>
          </div>
          {projects.length && !visible.length ? (
            <div className="fo-lobby-no-match" role="status">
              <p>
                {needle
                  ? msg(
                      `没有名字包含「${query.trim()}」的项目。`,
                      `No project names contain “${query.trim()}”.`,
                    )
                  : msg('这一类还没有项目。', 'No projects match this filter.')}
              </p>
              <button
                type="button"
                className="fo-text-button"
                onClick={() => {
                  setQuery('');
                  setFilter('all');
                }}
              >
                {msg('显示全部项目', 'Show all projects')}
              </button>
            </div>
          ) : (
            <ul className="fo-lobby-grid" aria-label={msg('项目', 'Projects')}>
              <NewProjectCard onCreate={() => create()} />
              {visible.map((project, index) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  index={index + 1}
                  now={now}
                  onOpen={() => onOpenProject(project.id)}
                  onRename={() => setPending({ kind: 'rename', project })}
                  onDelete={() => setPending({ kind: 'delete', project })}
                />
              ))}
              {!projects.length &&
                studioExamples().map(example => (
                  <ExampleCard
                    key={example.id}
                    example={example}
                    onOpen={() => startExample(example)}
                  />
                ))}
            </ul>
          )}
        </main>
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
