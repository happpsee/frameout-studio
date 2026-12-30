import { JoinInvitation, invitation } from './core/team/JoinInvitation';
import { creationFailure } from './core/project/new-project';
import IndexGuard from './core/project/IndexGuard';
import { msg, useLocale } from './i18n';
import ProjectLoadFailure from './shell/ProjectLoadFailure';
import { useEffect, useRef, useState } from 'react';
import { HashRouter, MemoryRouter, Navigate, Route, Routes } from 'react-router';
import Landing from './shell/landing/Landing';
import { Lobby, Studio, StudioStatus } from './shell/pages';
import { useAppCommands } from './core/agent/useAppCommands';
import { flushDesktopStorage, hasFailedProjectWrites } from './core/project/desktop-storage';
import { desktopBridge, isDesktop } from './platform';
import {
  defaultProjectId,
  markIntroSeen,
  upgradeOldAddress,
  useProjectRoute,
} from './shell/useProjectRoute';

const TITLES = {
  'zh-CN': {
    intro: '帧外 FRAMEOUT — 让灵感，发生。',
    lobby: '项目 — 帧外 FRAMEOUT',
    studio: '创作画布 — 帧外 FRAMEOUT',
  },
  en: {
    intro: 'FRAMEOUT — Make a Scene',
    lobby: 'Projects — FRAMEOUT',
    studio: 'Canvas — FRAMEOUT',
  },
};

/** An old address that names no project opens the last one used. */
function LastProject({ onBack }: { onBack: () => void }) {
  const id = defaultProjectId();
  if (id) return <Navigate to={`/studio/${id}`} replace />;
  return (
    <div role="alert" className="fo-page-status">
      {creationFailure()}
      <button type="button" onClick={onBack}>
        {msg('返回项目列表', 'Back to projects')}
      </button>
    </div>
  );
}

function Pages({ blocked }: { blocked: boolean }) {
  const locale = useLocale();
  const {
    view,
    startsWithIntro,
    kept,
    beforeLeave,
    studioActive,
    waitingForEditor,
    failure,
    dismissFailure,
    phase,
    notice,
    openProject,
    showLobby,
    showIntro,
    leaveIntro,
  } = useProjectRoute(blocked);
  // An agent can list projects and open one (docs/architecture/agent-plugin.md).
  useAppCommands(openProject);
  useEffect(() => {
    // Record the first display, including when the user quits before entering the canvas.
    if (isDesktop() && view === 'intro') markIntroSeen();
  }, [view]);
  // The preload bridge runs close handlers in parallel. Check the list and earlier projects
  // only after the mounted editor has had a chance to finish or retry its own save.
  const saveEditor = useRef<(() => Promise<void>) | null>(null);
  useEffect(
    () =>
      desktopBridge()?.onBeforeClose(async () => {
        await saveEditor.current?.();
        await flushDesktopStorage();
        if (hasFailedProjectWrites()) throw new Error('Unsaved desktop projects');
      }),
    [],
  );
  useEffect(() => {
    if (view === 'studio') document.body.dataset.studio = 'true';
    else delete document.body.dataset.studio;
    document.title = TITLES[locale][view];
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description)
      description.content =
        locale === 'en'
          ? 'Generate images and video on an infinite canvas with your own API keys, arrange shots, and export a film locally.'
          : '帧外 FRAMEOUT：在自由画布上生成图片和视频，自己挑画面、排镜头，连成一条成片。需要自备火山方舟或 OpenAI 的 API Key。';
    return () => {
      delete document.body.dataset.studio;
    };
  }, [view, locale]);

  const [review, setReview] = useState<{ project: string; shot: string }>();
  const landing = <Landing onOpenStudio={leaveIntro} />;
  const lobby = (
    <Lobby
      onOpenReview={(project, shot) => {
        setReview({ project, shot });
        openProject(project);
      }}
      onOpenProject={id => {
        setReview(undefined);
        openProject(id);
      }}
      onShowIntro={() => showIntro()}
    />
  );
  return (
    <>
      {!blocked && (
        <Routes>
          <Route path="/" element={startsWithIntro ? landing : lobby} />
          <Route path="/intro" element={landing} />
          <Route path="/projects" element={lobby} />
          <Route path="/studio" element={<LastProject onBack={showLobby} />} />
          {/* The studio is drawn below, outside the routes, so it can stay mounted while hidden. */}
          <Route path="/studio/:projectId" element={null} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      )}
      {view === 'studio' &&
        !studioActive &&
        (waitingForEditor ? (
          <StudioStatus onBack={showLobby} />
        ) : (
          <div className="fo-page-status" role="status">
            {msg('正在读取项目…', 'Opening project…')}
            <button type="button" onClick={showLobby}>
              {msg('返回项目列表', 'Back to projects')}
            </button>
          </div>
        ))}
      {view === 'lobby' && failure && (
        <ProjectLoadFailure
          failure={failure}
          onClose={dismissFailure}
          onRetry={() => openProject(failure.id)}
        />
      )}
      {kept && (
        <Studio
          key={kept.id}
          projectId={kept.id}
          loaded={kept.project}
          beforeLeave={beforeLeave}
          saveEditor={saveEditor}
          reviewShot={review?.project === kept.id ? review.shot : undefined}
          onCloseReview={() => setReview(undefined)}
          active={!blocked && studioActive}
          onClose={showLobby}
          onShowIntro={() => showIntro(kept.id)}
        />
      )}
      <div className="fo-curtain" data-phase={phase} aria-hidden="true">
        <i className="fo-curtain-block" />
        <i className="fo-curtain-block">Frameout</i>
      </div>
      {notice && (
        <div className="fo-toast fo-app-notice is-visible" role="status" aria-live="polite">
          {notice}
        </div>
      )}
    </>
  );
}

export default function App() {
  const pages = <IndexGuard>{blocked => <Pages blocked={blocked} />}</IndexGuard>;
  // The desktop app has no address bar, so its pages live in memory.
  if (isDesktop()) return <MemoryRouter>{pages}</MemoryRouter>;
  const link = invitation();
  if (link) return <JoinInvitation token={link} />;
  upgradeOldAddress();
  return <HashRouter>{pages}</HashRouter>;
}
