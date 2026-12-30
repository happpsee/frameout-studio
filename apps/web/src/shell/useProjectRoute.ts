import { msg } from '../i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useMatch, useNavigate } from 'react-router';
import {
  DESKTOP_INTRO_KEY,
  readStoredValue,
  writeStoredValue,
} from '../core/project/desktop-storage';
import { preloadLobby, preloadStudio, useStudioReady } from './pages';
import { isDesktop, storageBridge } from '../platform';
import { projectIndexProblem, unavailableStorageMessage } from '../core/project/index-problem';
import { creationFailure, createForOpen } from '../core/project/new-project';
import { bindExampleRequest, findExample, type StudioExample } from './misc/examples';
import type { ProjectState } from '../types';
import type { LoadFailure } from './ProjectLoadFailure';
import {
  findProject,
  lastOpenedProjectId,
  listProjects,
  markProjectOpened,
  prepareProject,
  subscribeProjects,
} from '../core/project/projects';

export type View = 'intro' | 'lobby' | 'studio';

const missingProjectNotice = () =>
  msg('没有找到这个项目，已回到项目列表', 'Project not found. Back to your projects.');
const deletedProjectNotice = () =>
  msg(
    '这个项目已删除，可在「已删除项目」里恢复',
    'This project was deleted. You can restore it from Deleted projects.',
  );

/** The page-change curtain: its blocks and timings are in styles/transition.css. */
export type CurtainPhase = 'idle' | 'cover' | 'uncover';
const COVER_MS = 800;
const UNCOVER_MS = 840;
/** Motion is welcome. A browser without `matchMedia`, or a test stub answering yes to everything, gets none. */
const curtainAllowed = () =>
  !!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const introSeen = () => readStoredValue(DESKTOP_INTRO_KEY) === 'seen';
export function markIntroSeen() {
  try {
    if (introSeen()) return;
    void writeStoredValue(DESKTOP_INTRO_KEY, 'seen')?.catch(() => {});
  } catch {
    /* Only decides what the next visit opens with. */
  }
}
/** The project exists and is not in the trash. */
function openable(id: string): boolean {
  const entry = findProject(id);
  return entry !== undefined && entry.deletedAt === undefined;
}

/** The project an old `#/studio` address meant: the last one opened, else the newest, else a new one. */
export function defaultProjectId() {
  return lastOpenedProjectId() ?? listProjects()[0]?.id ?? createForOpen();
}

/** Addresses were once written without the slash (`#studio/abc`); keep those links working. */
export function upgradeOldAddress() {
  if (/^#(intro|projects|studio)/.test(location.hash))
    history.replaceState(history.state, '', `#/${location.hash.slice(1)}`);
}

function viewAt(studioId: string | null, pathname: string, startsWithIntro: boolean): View {
  if (studioId) return 'studio';
  return pathname === '/intro' || (pathname === '/' && startsWithIntro) ? 'intro' : 'lobby';
}

function useNotice() {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice] as const;
}

function useIntro(
  go: (target: string) => void,
  openProject: (id: string) => void,
  setNotice: (text: string) => void,
) {
  const returnTo = useRef<string | null>(null);
  const showLobby = useCallback(() => go('/projects'), [go]);
  const showIntro = useCallback(
    (from: string | null = null) => {
      returnTo.current = from;
      go('/intro');
    },
    [go],
  );
  /** "打开创作画布" and the example tiles on the introduction. */
  const leaveIntro = useCallback(
    (exampleId?: StudioExample['id']) => {
      markIntroSeen();
      const problem = projectIndexProblem();
      if (problem)
        return setNotice(
          problem === 'unavailable' ? unavailableStorageMessage() : creationFailure(),
        );
      const back = returnTo.current;
      returnTo.current = null;
      const example = exampleId && findExample(exampleId);
      if (!example && back && openable(back)) return openProject(back);
      if (!example && listProjects().length) return showLobby();
      const id = createForOpen(example?.name);
      if (!id) {
        setNotice(creationFailure());
        if (!projectIndexProblem()) showLobby();
        return;
      }
      if (example) bindExampleRequest(id, example.id);
      openProject(id);
    },
    [openProject, showLobby, setNotice],
  );

  return { showLobby, showIntro, leaveIntro };
}

/**
 * Moving between the app's three places: the introduction, the project list and a project's
 * studio. The routes themselves are declared in App.tsx; this hook decides when to go where.
 *
 * The last studio stays mounted (hidden) while the list or introduction shows, so an unfinished
 * prompt, the in-page key and undo history survive a quick look around. `kept` is that project.
 */
export function useProjectRoute(blocked: boolean) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const studioId = useMatch('/studio/:projectId')?.params.projectId ?? null;
  // Decided once: a first-time visitor sees the introduction at the bare address all visit long.
  const [startsWithIntro] = useState(() => !introSeen());
  const view = viewAt(studioId, pathname, startsWithIntro);
  const [kept, setKept] = useState<{ id: string; project: ProjectState } | null>(null);
  // Local reads wait for the editor. A file bridge can read in parallel, but the
  // prepared project is not open until the editor is ready to mount.
  const waitingForEditor = !useStudioReady() && (!storageBridge() || kept?.id === studioId);
  const [failure, setFailure] = useState<LoadFailure>();
  const [notice, setNotice] = useNotice();
  const here = useRef({ pathname, view, studioId });
  here.current = { pathname, view, studioId };
  const opening = useRef<AbortController | null>(null);
  const beforeLeave = useRef<(() => boolean) | null>(null);
  const scroll = useRef(0);
  const [phase, setPhase] = useState<CurtainPhase>('idle');
  const target = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const cancelCover = useCallback(() => {
    if (target.current === null) return;
    clearTimeout(timer.current);
    target.current = null;
    setPhase('idle');
  }, []);
  useEffect(() => {
    // HashRouter may defer rendering Back/Forward until after the timer fires.
    // Cancel on the same history event, while the previous target is still pending.
    if (!isDesktop()) window.addEventListener('popstate', cancelCover);
    return () => {
      window.removeEventListener('popstate', cancelCover);
      clearTimeout(timer.current);
    };
  }, [cancelCover]);

  const go = useCallback(
    (to: string) => {
      setFailure(undefined);
      if (here.current.view === 'intro') scroll.current = window.scrollY;
      if (to === here.current.pathname && target.current === null) return;
      if (to === '/projects') void preloadLobby();
      // An unfinished open can be cancelled immediately, even if the read never returns.
      const leavingDownload =
        here.current.view === 'studio' && waitingForEditor && to === '/projects';
      if (leavingDownload || (opening.current && !opening.current.signal.aborted)) {
        cancelCover();
        opening.current?.abort();
        return void navigate(to, { replace: true });
      }
      if (!curtainAllowed()) {
        cancelCover();
        return void navigate(to);
      }
      // Already covering: the latest destination wins when the curtain has closed.
      const covering = target.current !== null;
      target.current = to;
      if (covering) return;
      clearTimeout(timer.current);
      setPhase('cover');
      timer.current = window.setTimeout(() => {
        const latest = target.current;
        target.current = null;
        if (latest && latest !== here.current.pathname) void navigate(latest);
        setPhase('uncover');
        timer.current = window.setTimeout(() => setPhase('idle'), UNCOVER_MS);
      }, COVER_MS);
    },
    [navigate, cancelCover, waitingForEditor],
  );

  const openProject = useCallback(
    (id: string) => {
      const entry = findProject(id);
      if (!entry || entry.deletedAt !== undefined) {
        setNotice(entry ? deletedProjectNotice() : missingProjectNotice());
        go('/projects');
        return;
      }
      // Load the editor in parallel with project files and the page transition.
      setNotice('');
      void preloadStudio();
      go(`/studio/${id}`);
    },
    [go, setNotice],
  );

  const { showLobby, showIntro, leaveIntro } = useIntro(go, openProject, setNotice);

  // Every entry point, including old URLs and browser history, must read before autosave mounts.
  useEffect(() => {
    // The index can become unreadable in another tab while a link or history change arrives.
    if (blocked) return;
    // The previous editor stays mounted while switching routes. Give an unsaved local draft
    // a chance to stop navigation before another project can replace it, including browser Back.
    if (kept && kept.id !== studioId && beforeLeave.current && !beforeLeave.current()) {
      navigate('/studio/' + kept.id, { replace: true });
      return;
    }
    if (!studioId) return;
    setFailure(undefined);
    const unavailable = () => {
      setNotice(findProject(studioId) ? deletedProjectNotice() : missingProjectNotice());
      navigate('/projects', { replace: true });
    };
    const entry = findProject(studioId);
    if (kept?.id === studioId) {
      if (waitingForEditor) return void preloadStudio();
      if (entry && entry.deletedAt === undefined) markProjectOpened(studioId);
      return;
    }
    if (!entry || entry.deletedAt !== undefined) return unavailable();
    // Direct links skip openProject. Start the shared download alongside file I/O.
    void preloadStudio();
    if (waitingForEditor) return;

    const controller = new AbortController();
    opening.current = controller;
    const { signal } = controller;
    prepareProject(studioId, signal).then(
      project => {
        if (signal.aborted) return;
        if (!openable(studioId)) return unavailable();
        setKept({ id: studioId, project });
      },
      error => {
        if (signal.aborted) return;
        setFailure({ id: studioId, title: entry.title, error });
        navigate('/projects', { replace: true });
      },
    );
    return () => controller.abort();
  }, [blocked, studioId, kept, navigate, setNotice, waitingForEditor]);

  // Back on the introduction: return to where the reader was.
  useEffect(() => {
    if (view !== 'intro') return;
    const frame = requestAnimationFrame(() =>
      window.scrollTo({ top: scroll.current, behavior: 'instant' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [view]);

  // A project deleted from the list must not stay mounted behind it.
  useEffect(
    () =>
      subscribeProjects(() =>
        setKept(item =>
          item && (openable(item.id) || here.current.studioId === item.id) ? item : null,
        ),
      ),
    [],
  );

  return {
    view,
    startsWithIntro,
    /** The studio to draw, and whether it is the page on screen. */
    kept,
    beforeLeave,
    studioActive: view === 'studio' && kept?.id === studioId && !waitingForEditor,
    waitingForEditor,
    failure,
    dismissFailure: () => setFailure(undefined),
    phase,
    notice,
    openProject,
    showLobby,
    showIntro,
    leaveIntro,
  };
}
