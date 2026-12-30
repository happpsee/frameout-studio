import IndexFailure from './project/IndexFailure';
import { ProjectPayment } from './team/ProjectPayment';
import CastStrip from './world/CastStrip';
import SaveToWorld from './world/SaveToWorld';
import { msg } from '../i18n';
import { displayProjectTitle } from './project/project';
import { editorText as t, assetCount } from './editor-text';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { accountSnapshot, subscribeAccount } from '../shell/settings/account';
import type { Card, ProjectState } from '../types';
import { outdatedCards, outdatedCount } from './storyboard/outdated';
import { useWorldLibrary } from './world/useWorldLibrary';
import { useWorkspace } from './project/useWorkspace';
import { useGeneration } from './generation/useGeneration';
import { useEngineTasks } from './generation/useEngineTasks';
import { useCanvas } from './canvas/useCanvas';
import { useFileImport } from './canvas/useFileImport';
import { useAgentCommands } from './agent/useAgentCommands';
import { useCardActions } from './canvas/useCardActions';
import { useStudioShortcuts } from './canvas/useStudioShortcuts';
import { useSelectionLayout } from './canvas/useSelectionLayout';
import { useWorkflow } from './generation/useWorkflow';
import { useExampleImport } from '../shell/misc/useExampleImport';
import { useNotes } from './canvas/useNotes';
import { useStoryboard } from './storyboard/useStoryboard';
import { gridSpacing } from './canvas/canvas-camera';
import FineCut from './fine-cut/FineCut';
import { directorModel } from './director/director-brain';
import { modelSeconds } from './production/BoardEditor';
import { linkedIds } from './canvas/notes';
import { nextRole } from './generation/consistency';
import { thumbnails, wantsOriginal } from './canvas/thumbnails';
import { CanvasNote } from './canvas/CanvasNote';
import CardPrompt from './generation/CardPrompt';
import { formatYuan, projectCost, totalCost } from './generation/pricing';
import { mentionNames, resolveMentions } from './generation/mentions';
import { useOpenPrompts } from './generation/useOpenPrompts';
import { cardPrompt, type PromptAction } from './generation/card-prompt';
import { CARD_CENTER } from './canvas/canvas-camera';
import FlowStage from './canvas/FlowStage';
import { addText, linkedTexts, removeText, textDraft, withTexts } from './canvas/text-links';
import {
  addReference,
  draftCard,
  DRAFT_LABEL,
  removeReference,
  renameLink,
  reorderReferences,
  sentReferences,
} from './canvas/card-links';
import { readStoredValue } from './project/desktop-storage';
import { isDesktop, storageBridge } from '../platform';
import ProjectBackupDialog from './project/ProjectBackupDialog';
import DirectorDialog from './director/DirectorDialog';
import AssistantPanel from './assistant/AssistantPanel';
import { redrawOf, refusedFrame } from './generation/privacy-redraw';
import { projectDataKeys } from './project/projects';
import APISettings from '../shell/settings/APISettings';
import Icon from '../ui/Icon';
import { CanvasCard, jobNote, pending } from './canvas/CanvasCard';
import { partEditOf, regeneration } from './generation/regenerate';
import FilmTimeline from './film/FilmTimeline';
import { useFilm } from './film/useFilm';
import PreviewDialog from './film/PreviewDialog';
import FilmCard from './film/FilmCard';
import { addSound } from './film/sound-clips';
import { extractAudioCard, filmToCard, trimVideoCard } from './canvas/derived-cards';
import TrimDialog from './canvas/TrimDialog';
import { setMusic } from './film/music';
import { FILM_ID, removeShot } from './canvas/film-node';
import ExportDialog from './film/ExportDialog';
import ConsistencyDialog from './generation/ConsistencyDialog';
import { referenceCards } from './generation/consistency';
import WorkflowPanel from './generation/WorkflowPanel';
import AssetLibrary from './canvas/AssetLibrary';
import StudioHeader, { type StudioView } from './StudioHeader';
import { ReviewDialog } from './film/ShotReviews';
import ShotList from './canvas/ShotList';
import CanvasTools, { type PanelTab } from './canvas/CanvasTools';
import SelectionActions from './canvas/SelectionActions';
import CompareModels from './storyboard/CompareModels';
import ShotGrid from './storyboard/ShotGrid';
import MultiSelectionBar from './canvas/MultiSelectionBar';
import ZoomControl from './canvas/ZoomControl';
import Composer from './generation/Composer';
import HelpDialog from '../shell/misc/HelpDialog';
import BrowserStorageNotice from '../shell/misc/BrowserStorageNotice';

function needsInitialFit(projectId: string) {
  try {
    const saved = JSON.parse(readStoredValue(projectDataKeys(projectId).project) || 'null');
    return !(
      saved?.version === 1 &&
      Array.isArray(saved.cards) &&
      Array.isArray(saved.sequence) &&
      ['x', 'y', 'zoom'].every(key => Number.isFinite(saved.camera?.[key]))
    );
  } catch {
    return true;
  }
}

interface StudioProps {
  /** Mount with key={projectId}: undo history and generation state belong to one project. */
  projectId: string;
  loaded?: ProjectState;
  beforeLeave?: { current: (() => boolean) | null };
  saveEditor?: { current: (() => Promise<void>) | null };
  reviewShot?: string;
  onCloseReview?: () => void;
  /** Back to the project list. */
  onClose: () => void;
  onShowIntro?: () => void;
  active?: boolean;
}

export default function Studio(props: StudioProps) {
  // Visible quotes follow changes to payment sources and the account site's price.
  useSyncExternalStore(subscribeAccount, accountSnapshot);
  return (
    <ProjectPayment projectId={props.projectId}>
      <StudioContent {...props} />
    </ProjectPayment>
  );
}

function StudioContent({
  projectId,
  loaded,
  beforeLeave,
  saveEditor,
  reviewShot,
  onCloseReview,
  onClose,
  onShowIntro = onClose,
  active: isActive = true,
}: StudioProps) {
  const desktop = isDesktop();
  const {
    project,
    projectRef,
    update,
    undo,
    redo,
    canUndo,
    canRedo,
    saveStatus,
    saveConflict,
    allowLeave,
    flush,
    renameProject,
    createCheckpoint,
    restoreCheckpoint,
  } = useWorkspace(projectId, loaded);
  useEffect(() => {
    if (!beforeLeave) return;
    beforeLeave.current = allowLeave;
    return () => {
      beforeLeave.current = null;
    };
  }, [allowLeave, beforeLeave]);
  const library = useWorldLibrary();
  const outdated = useMemo(
    () => outdatedCards({ cards: project.cards, production: project.production }, library),
    [project.cards, project.production, library],
  );
  // Elements
  const studioRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const selectionRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  // Dialogs and panels
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  /** The video being cut into a new card, while its dialog is open. */
  const [trimming, setTrimming] = useState<Card | null>(null);
  /** The card being kept in a world, while 存入世界观 is open. */
  const [savingToWorld, setSavingToWorld] = useState<Card | null>(null);
  const [fineCutOpen, setFineCutOpen] = useState(false);
  const [consistencyOpen, setConsistencyOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab | null>(null);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [directorOpen, setDirectorOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [view, setView] = useState<StudioView>('canvas');
  const [toastText, setToastText] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Capture before effects: StrictMode cleanup may save a default camera before
  // the second effect setup. That save should not suppress the first fit.
  const [fitOnOpen] = useState(() => needsInitialFit(projectId));
  const didInitialFit = useRef(!fitOnOpen);

  const toast = useCallback((message: string) => {
    setToastText(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastText(''), 3300);
  }, []);
  const {
    timelineOpen,
    toggleTimeline,
    preview,
    closePreview,
    exporting,
    closeExport,
    addToSequence,
    openExport,
    openPreview,
    updateDuration,
  } = useFilm({ project, projectRef, update, toast });
  const getProject = useCallback(() => projectRef.current, [projectRef]);
  const openSettings = useCallback((notice = '') => {
    setSettingsNotice(notice);
    setSettingsOpen(true);
  }, []);
  const engineTasks = useEngineTasks({ projectId, update, getProject, flush, toast });
  const generation = useGeneration({
    getProject,
    update,
    toast,
    openSettings,
    engine: engineTasks,
  });
  const workflow = useWorkflow({
    project,
    projectRef,
    update,
    generation,
    flush,
    createCheckpoint,
    toast,
    openSettings,
    enabled: isActive,
  });
  const active = generation.active || workflow.running || workflow.settling;
  const { stop: stopGeneration } = generation;
  const { pause: pauseWorkflow } = workflow;
  const generationActive = useRef(active);
  generationActive.current = active;
  const { importFiles, importNarration, pendingImports } = useFileImport({
    projectRef,
    viewportRef,
    update,
    toast,
  });
  useAgentCommands({
    active: isActive,
    projectId,
    projectRef,
    update,
    importFiles,
    toast,
    engine: engineTasks,
    config: () => generation.config,
  });
  useEffect(() => {
    if (!desktop || !saveEditor) return;
    saveEditor.current = async () => {
      pauseWorkflow();
      stopGeneration();
      await Promise.all(pendingImports.current);
      await flush();
    };
    return () => {
      saveEditor.current = null;
    };
  }, [desktop, saveEditor, flush, stopGeneration, pauseWorkflow, pendingImports]);
  useEffect(() => {
    // Leaving for the project list: save now so the list shows the latest counts and cover.
    if (!isActive && storageBridge()) flush().catch(() => {});
  }, [isActive, flush]);
  const canvas = useCanvas({
    active: isActive,
    viewportRef,
    projectRef,
    update,
    addToSequence,
    onFiles: importFiles,
    onTemplateDrop: (id, point) => workflow.dropTemplate.current?.(id, point),
    onBackgroundDoubleClick: () => promptRef.current?.focus(),
  });
  const { cancelGesture, fit: fitCanvas, zoomBy, setTool } = canvas;
  useExampleImport({
    projectId,
    active: isActive,
    projectRef,
    update,
    viewportRef,
    camera: canvas.camera,
    restoreCamera: canvas.restoreCamera,
    setPrompt: generation.setPrompt,
    toast,
  });
  const notes = useNotes({
    projectRef,
    update,
    viewportRef,
    workflow,
    clearCards: () => canvas.selection.select(null),
    toast,
  });
  const storyboard = useStoryboard({
    project,
    projectRef,
    update,
    config: generation.config,
    workflow,
    busy: active,
    toast,
    needSettings: openSettings,
    addToSequence,
    importFiles,
  });
  const linked = linkedIds(project, project.selected, notes.selected);
  const original = wantsOriginal(canvas.camera.zoom, window.devicePixelRatio);
  useEffect(() => {
    // Off-screen cards too, so panning to them does not load their full files first.
    project.cards.forEach(thumbnails.request);
  }, [project.cards]);
  const selected = project.cards.find(card => card.id === project.selected);
  const prompts = useOpenPrompts(project.cards);
  const hasSelection = Boolean(selected);
  const selectedJobStatus = selected?.job?.status;
  const selectedPosition = selected;
  const { removeSelected, toggleReference, arrangeCards, tidyCanvas } = useCardActions({
    projectRef,
    update,
    toast,
    active,
    cancelGesture,
    fitCanvas,
    provider: generation.config.provider,
  });
  // Stable callbacks let memoized cards and the sequence skip renders; they call the latest handlers.
  const cardActions = useRef<{
    openPreview: (card?: Card, start?: number) => void;
    updateDuration: (card: Card, duration: number) => void;
  }>(null!);
  const { show: showPrompt } = prompts;
  /** The user picked a card: select it and open its prompt box. */
  const selectCard = useCallback(
    (id: string) => {
      showPrompt(id);
      update(draft => {
        draft.selected = id;
      }, false);
    },
    [update, showPrompt],
  );
  const cardKind = (id: string) => projectRef.current.cards.find(card => card.id === id)?.kind;
  /** Lays a card's sound under the whole film, in place of any music before it. */
  const makeMusic = (id: string) => {
    update(draft => setMusic(draft, id));
    toast('已设为背景音乐，铺满整部成片 · 在下方音乐轨调音量和淡入淡出');
  };
  const openCard = useCallback(
    (id: string) => {
      const card = projectRef.current.cards.find(c => c.id === id);
      if (card) cardActions.current.openPreview(card);
    },
    [projectRef],
  );
  const cardDuration = useCallback(
    (card: Card, duration: number) => cardActions.current.updateDuration(card, duration),
    [],
  );
  const previewShot = useCallback(
    (card: Card) => {
      update(draft => {
        draft.selected = card.id;
      }, false);
      cardActions.current.openPreview(card);
    },
    [update],
  );
  const guardedUndo = () => {
    canvas.cancelGesture();
    if (!active) undo();
  };
  const guardedRedo = () => {
    canvas.cancelGesture();
    if (!active) redo();
  };

  useEffect(() => () => clearTimeout(toastTimer.current), []);
  useEffect(() => {
    if (!isActive || didInitialFit.current) return;
    const frame = requestAnimationFrame(() => {
      fitCanvas(false);
      didInitialFit.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [isActive, fitCanvas]);
  useEffect(() => {
    if (isActive) return;
    if (generationActive.current) stopGeneration();
    cancelGesture();
    setSettingsOpen(false);
    setHelpOpen(false);
    setZoomOpen(false);
    setBackupOpen(false);
    setDirectorOpen(false);
    closePreview();
    closeExport();
    setConsistencyOpen(false);
    if (
      document.activeElement instanceof HTMLElement &&
      studioRef.current?.contains(document.activeElement)
    )
      document.activeElement.blur();
  }, [isActive, stopGeneration, cancelGesture, closePreview, closeExport]);
  useStudioShortcuts({
    isActive,
    active,
    undo,
    redo,
    cancelGesture,
    fitCanvas,
    zoomBy,
    setTool,
    projectRef,
    removeSelected,
    update,
    tidyCanvas,
    setZoomOpen,
  });
  cardActions.current = { openPreview, updateDuration };
  const { selectionStyle, outside } = useSelectionLayout({
    isActive,
    desktop,
    viewportRef,
    composerRef,
    selectionRef,
    camera: canvas.camera,
    selectedPosition,
    hasSelection,
    mode: generation.mode,
    selectedJobStatus,
  });
  /** Starts what a card's prompt box asked for. Draft cards are filled from their linked cards. */
  const runPrompt = (card: Card, action: PromptAction, typed: string) => {
    const sent = sentReferences(card, project).cards;
    // "@name" becomes "图N" in the order the images are sent, in typed and linked words alike.
    const prompt = resolveMentions(
      withTexts(typed, linkedTexts(card, project.notes)),
      mentionNames(sent, card),
    );
    const textIds = card.textIds;
    const draft = card.label === DRAFT_LABEL;
    if (action.kind === 'video' && draft) {
      const first = sent.find(
        item => item.id !== card.id && item.kind === 'image' && !item.missingMedia,
      );
      if (!first) return toast(t('先从一张图片拉线连到这里，它会作为视频的首帧'));
      void generation.generate(first, {
        prompt,
        mode: 'video',
        position: { x: card.x, y: card.y },
        replace: card.id,
      });
    } else if (action.kind === 'video')
      // A storyboard shot runs as long as the breakdown said.
      void generation.generate(card, { prompt, mode: 'video', config: shotConfig(card) });
    else if (action.kind === 'redo')
      void generation.generate(action.source, { prompt, mode: 'video', near: card });
    else
      void generation.generate(undefined, {
        prompt,
        mode: 'image',
        near: card,
        replace: action.replace ? card.id : undefined,
        // Exactly what the box shows, in its order; a failed retry keeps the project's references.
        references: action.replace && !draft ? undefined : sent,
        textIds,
      });
  };
  const shotConfig = (card: Card) =>
    card.storyboard && {
      ...generation.config,
      duration: modelSeconds(card.storyboard.seconds, generation.config),
    };
  const taskNote =
    selected?.job && pending(selected)
      ? jobNote(selected, refusedFrame(selected, project.cards)?.reason)
      : selected?.remoteTemporary
        ? t('供应商素材链接可能过期，请及时下载保存。')
        : '';

  const openPanel = (tab: PanelTab) => {
    setAssetsOpen(false);
    setPanelTab(current => (current === tab ? null : tab));
  };
  const focusCard = (card: Card) => {
    canvas.cancelGesture();
    update(draft => {
      draft.selected = card.id;
    }, false);
    const rect = viewportRef.current?.getBoundingClientRect();
    if (rect)
      canvas.restoreCamera({
        zoom: canvas.camera.zoom,
        x: rect.width / 2 - (card.x + CARD_CENTER.x) * canvas.camera.zoom,
        y: rect.height / 2 - (card.y + CARD_CENTER.y) * canvas.camera.zoom,
      });
  };
  const references = referenceCards(project);
  const referenceIds = new Set(references.map(card => card.id));
  const composer = (
    <Composer
      generation={generation}
      directorModel={directorModel(generation.config, project)}
      busy={active}
      notes={project.consistency?.notes ?? ''}
      references={references}
      taskNote={taskNote}
      onConsistency={() => setConsistencyOpen(true)}
      onSettings={() => openSettings()}
      formRef={composerRef}
      promptRef={promptRef}
      world={project.world}
    />
  );
  const canvasTools = (
    <CanvasTools
      tool={canvas.tool}
      onTool={canvas.setTool}
      onUpload={() => fileInput.current?.click()}
      onAddNote={notes.add}
      onDirector={() => setDirectorOpen(true)}
      assistantOpen={assistantOpen}
      onAssistant={() => setAssistantOpen(value => !value)}
      onTidy={tidyCanvas}
      listView={view === 'list'}
      onToggleList={() => setView(value => (value === 'list' ? 'canvas' : 'list'))}
      assetsOpen={assetsOpen}
      onToggleAssets={() => {
        setPanelTab(null);
        setAssetsOpen(value => !value);
      }}
      panelTab={panelTab}
      onPanel={openPanel}
      canUndo={canUndo}
      canRedo={canRedo}
      busy={active}
      onUndo={guardedUndo}
      onRedo={guardedRedo}
      onHelp={() => setHelpOpen(true)}
    />
  );
  const workflowPanel = isActive && panelTab && (
    <WorkflowPanel
      update={update}
      selectedCardIds={
        canvas.selection.ids.length ? canvas.selection.ids : selected ? [selected.id] : []
      }
      tab={panelTab}
      onTab={setPanelTab}
      onClose={() => setPanelTab(null)}
      project={project}
      workflow={workflow}
      busy={active}
      createCheckpoint={createCheckpoint}
      restoreCheckpoint={id => {
        canvas.cancelGesture();
        restoreCheckpoint(id);
        canvas.restoreCamera(projectRef.current.camera);
      }}
      toast={toast}
      selectCard={id =>
        update(draft => {
          draft.selected = id;
        }, false)
      }
      addToSequence={addToSequence}
    />
  );

  return (
    <div
      ref={studioRef}
      id="studio-root"
      className={`fo-studio${desktop ? ' is-desktop' : ''}`}
      hidden={!isActive}
    >
      <div className="fo-app">
        <StudioHeader
          title={project.title}
          onRename={renameProject}
          saveStatus={saveStatus}
          hasShots={project.sequence.length > 0}
          workflowOpen={panelTab !== null}
          view={view}
          onView={setView}
          onHome={() => {
            canvas.cancelGesture();
            onClose();
          }}
          onHelp={() => setHelpOpen(true)}
          onToggleWorkflow={() => setPanelTab(value => (value ? null : 'workflow'))}
          onSettings={() => openSettings()}
          onExportProject={() => setBackupOpen(true)}
          onExportVideo={openExport}
          onFineCut={() => setFineCutOpen(true)}
          onPreview={() => openPreview()}
        />
        <IndexFailure />
        {saveConflict && (
          <div className="fo-save-conflict" role="alert">
            <span>
              {storageBridge()
                ? msg(
                    '项目已在别处修改。请先备份这份草稿，再刷新查看服务器版本。',
                    'This project changed elsewhere. Back up this draft before reloading the server version.',
                  )
                : msg(
                    '这个项目在其他标签页已更改或移除。请先备份当前草稿，再刷新页面。',
                    'This project changed or was removed in another tab. Back up this draft before reloading.',
                  )}
            </span>
            <button type="button" onClick={() => setBackupOpen(true)}>
              {msg('备份草稿', 'Back up draft')}
            </button>
          </div>
        )}
        <CastStrip
          projectId={projectId}
          project={project}
          update={update}
          config={generation.config}
          directorModel={directorModel(generation.config, project)}
        />
        <div className="fo-workspace-body">
          {desktop && (
            <nav className="fo-desktop-rail" aria-label={t('工作台工具')}>
              {canvasTools}
            </nav>
          )}
          {isActive && assetsOpen && (
            <AssetLibrary
              onComposeGrid={prompt => {
                generation.setMode('image');
                generation.setPrompt(prompt);
                setAssetsOpen(false);
                requestAnimationFrame(() => promptRef.current?.focus());
              }}
              sequence={project.sequence}
              update={update}
              importFiles={importFiles}
              cards={project.cards}
              selected={project.selected}
              onSelect={focusCard}
              onUpload={() => fileInput.current?.click()}
              onClose={() => setAssetsOpen(false)}
            />
          )}
          {desktop && workflowPanel}
          <div className="fo-workspace-center">
            <main
              ref={viewportRef}
              className={`fo-viewport${canvas.tool === 'hand' || canvas.space ? ' is-hand' : ''}${canvas.panning ? ' is-panning' : ''}${canvas.fileDrop ? ' is-file-drop' : ''}${view === 'list' ? ' is-list' : ''}`}
              aria-label={t('无限创作画布')}
              style={{
                backgroundSize: `${gridSpacing(canvas.camera.zoom)}px ${gridSpacing(canvas.camera.zoom)}px`,
                backgroundPosition: `${canvas.camera.x}px ${canvas.camera.y}px`,
              }}
            >
              <div className="fo-canvas-intro">
                <span className="fo-eyebrow">{msg('画布', 'Canvas')}</span>
                <span className="fo-canvas-count">{assetCount(project.cards.length)}</span>
                {outdated.size > 0 && (
                  <span className="fo-canvas-count fo-outdated-count" role="status">
                    {outdatedCount(outdated.size)}
                  </span>
                )}
                <span
                  className="fo-canvas-count"
                  title={msg(
                    '按火山方舟价目表估算，以控制台账单为准。总共花费包含已经删掉的生成素材',
                    'Estimated from Volcengine Ark pricing. The total includes assets you deleted. Check your provider invoice for the final charge.',
                  )}
                >
                  {msg('画布上约', 'On canvas')} {formatYuan(projectCost(project.cards))} ·{' '}
                  {msg('总共花费约', 'Estimated total')} {formatYuan(totalCost(project))}
                </span>
                <BrowserStorageNotice />
              </div>
              {view === 'list' && (
                <ShotList
                  outdated={outdated}
                  update={update}
                  project={project}
                  onPreview={previewShot}
                  onAddShot={addToSequence}
                  onLocate={({ card, noteId }) => {
                    setView('canvas');
                    if (card) focusCard(card);
                    else if (noteId) notes.select(noteId);
                  }}
                />
              )}
              <FlowStage
                canvas={canvas}
                cards={project.cards}
                notes={project.notes ?? []}
                sequence={project.sequence}
                music={project.music}
                film={project.film}
                selected={project.selected}
                consistency={project.consistency}
                raised={prompts.open}
                onLink={(from, to) => {
                  if (to === FILM_ID) {
                    if (cardKind(from) === 'audio') makeMusic(from);
                    else if (from.startsWith('note:'))
                      toast(
                        msg(
                          '文本不能加入成片，请连视频或图片',
                          'Connect a video or image to the film. Text cannot be added as a shot.',
                        ),
                      );
                    else addToSequence(from);
                    return;
                  }
                  const note = from.startsWith('note:') ? from.slice(5) : null;
                  if ([from, to].some(id => cardKind(id) === 'audio')) {
                    toast(
                      msg(
                        '音频不能当参考。选中音频卡片，点「加入音轨」。',
                        'Audio can’t be a reference. Select the audio card and choose Add to track.',
                      ),
                    );
                    return;
                  }
                  let linked = false;
                  update(draft => {
                    linked = note ? addText(draft, note, to) : addReference(draft, from, to);
                  });
                  if (!linked) toast(t('这条线已经有了，或者会连成一个圈'));
                }}
                onUnlink={id =>
                  update(draft => {
                    if (removeShot(draft, id)) return;
                    removeReference(draft, id);
                    removeText(draft, id);
                  })
                }
                onDraft={(from, at) => {
                  const card = from.startsWith('note:')
                    ? textDraft(from.slice(5), at)
                    : draftCard(from, at);
                  update(draft => {
                    draft.cards.push(card);
                    draft.selected = card.id;
                  });
                  prompts.show(card.id);
                }}
                onRename={(link, name) => update(draft => renameLink(draft, link, name))}
                render={{
                  film: () => (
                    <FilmCard
                      sequence={project.sequence}
                      cards={project.cards}
                      onPreview={() => openPreview()}
                    />
                  ),
                  card: card => {
                    const plan = prompts.open.has(card.id) && cardPrompt(card, project.cards);
                    return (
                      <>
                        <CanvasCard
                          outdated={outdated.get(card.id)}
                          card={card}
                          selected={
                            selected?.id === card.id || canvas.selection.ids.includes(card.id)
                          }
                          dragging={false}
                          reference={referenceIds.has(card.id)}
                          linked={linked.cards.has(card.id)}
                          original={original}
                          onSelect={selectCard}
                          onOpen={openCard}
                          onDuration={cardDuration}
                        />
                        {plan && (
                          <CardPrompt
                            key={card.id}
                            directorModel={directorModel(generation.config, project)}
                            card={card}
                            plan={plan}
                            busy={active}
                            onRun={(action, text) => runPrompt(card, action, text)}
                            onSaveShot={(shot, description) =>
                              update(draft => {
                                const target = draft.cards.find(item => item.id === card.id);
                                if (!target) return;
                                target.storyboard = shot;
                                target.prompt = description;
                              })
                            }
                            onClose={() => prompts.close(card.id)}
                            toast={toast}
                            world={project.world}
                            references={sentReferences(card, project)}
                            texts={linkedTexts(card, project.notes)}
                            config={generation.config}
                            onReorder={ids =>
                              update(draft => reorderReferences(draft, card.id, ids))
                            }
                            onUnlink={id =>
                              update(draft => removeReference(draft, `${id}>${card.id}:reference`))
                            }
                          />
                        )}
                      </>
                    );
                  },
                  note: note => (
                    <CanvasNote
                      note={note}
                      zoom={canvas.camera.zoom}
                      selected={notes.selected === note.id}
                      linked={linked.notes.has(note.id)}
                      workflow={project.workflow}
                      busy={active}
                      results={project.cards.filter(card => card.noteId === note.id).length}
                      onSelect={notes.select}
                      onChange={notes.change}
                      onMove={notes.move}
                      onRemove={notes.remove}
                      onUsePrompt={text => {
                        generation.setPrompt(text);
                        promptRef.current?.focus();
                        toast(t('已填入生成框'));
                      }}
                      onPlan={notes.plan}
                      onBreakdown={storyboard.run}
                      breakingDown={storyboard.reading === note.id}
                      onStart={() => void workflow.start()}
                      onPause={workflow.pause}
                      onSelectCard={selectCard}
                    />
                  ),
                }}
              />
              {!project.cards.length && !project.notes?.length && (
                <div className="fo-canvas-empty">
                  {desktop ? (
                    <>
                      <div className="fo-empty-symbol">
                        <Icon name="grid" />
                      </div>
                      <h2>{t('从第一个画面开始')}</h2>
                    </>
                  ) : (
                    <span>{t('从第一个画面开始。')}</span>
                  )}
                  <p>{t('上传图片或视频，输入提示词生成素材，或者先写一份脚本。')}</p>
                  <button
                    type="button"
                    className="fo-primary-button"
                    onClick={() => fileInput.current?.click()}
                  >
                    {t('添加素材')} <Icon name="plus" />
                  </button>
                  <button
                    type="button"
                    className="fo-inline-button"
                    onClick={() => notes.add('script')}
                  >
                    {t('先写脚本')}
                  </button>
                  <button
                    type="button"
                    className="fo-inline-button"
                    onClick={() => setAssistantOpen(true)}
                  >
                    {msg('交给助手：导入剧本或小说', 'Hand a script to the assistant')}
                  </button>
                </div>
              )}

              {!desktop && canvasTools}
              {assistantOpen ? (
                <AssistantPanel
                  project={project}
                  update={update}
                  config={generation.config}
                  model={directorModel(generation.config, project)}
                  storyboard={storyboard}
                  bar={storyboard.bar}
                  importFiles={files => importFiles(files)}
                  place={() => {
                    const rect = viewportRef.current?.getBoundingClientRect();
                    const { x, y, zoom } = canvas.camera;
                    return {
                      // Left of the view: the shots go to its right, clear of the panel.
                      x: (80 - x) / zoom,
                      y: ((rect?.height ?? 600) / 4 - y) / zoom,
                    };
                  }}
                  toast={toast}
                  onExport={openExport}
                  onClose={() => setAssistantOpen(false)}
                />
              ) : (
                storyboard.bar
              )}
              {selected && (
                <SelectionActions
                  card={selected}
                  outside={outside}
                  style={selectionStyle}
                  barRef={selectionRef}
                  busy={active}
                  isReference={referenceIds.has(selected.id)}
                  regeneration={regeneration(selected, project.cards)}
                  onGenerateVideo={() => {
                    // With nothing in the main prompt box, the words belong under the card.
                    const field = viewportRef.current?.querySelector<HTMLTextAreaElement>(
                      '.fo-card-prompt textarea',
                    );
                    if (generation.prompt.trim() || !field) void generation.generate(selected);
                    else {
                      field.focus();
                      toast(t('在卡片下方写下运镜或动作，再点图生视频'));
                    }
                  }}
                  onRegenerate={() => void generation.regenerate(selected)}
                  onResume={() => void generation.resume(selected)}
                  onToggleReference={() => toggleReference(selected.id)}
                  onSaveToWorld={() => setSavingToWorld(selected)}
                  onCycleRole={() =>
                    update(draft => {
                      const card = draft.cards.find(item => item.id === selected.id);
                      if (!card) return;
                      const role = nextRole(card.role);
                      if (role) card.role = role;
                      else delete card.role;
                    })
                  }
                  onAddShot={() => addToSequence(selected.id)}
                  onAddSound={() => {
                    update(draft => void addSound(draft, selected));
                    toast(
                      project.sequence.length
                        ? msg(
                            '声音已加入。可在音乐轨上调整时间和混音。',
                            'Audio added. Adjust timing and mixing on the Music track.',
                          )
                        : msg(
                            '声音已加入。添加第一个镜头后，可在音乐轨上调整。',
                            'Audio added. Add your first shot to adjust it on the Music track.',
                          ),
                    );
                  }}
                  onUseAsMusic={() => makeMusic(selected.id)}
                  onTrim={() => setTrimming(selected)}
                  onExtractAudio={() =>
                    void extractAudioCard(selected, {
                      project: projectRef.current,
                      importFiles,
                      update,
                    }).then(
                      () =>
                        toast(
                          msg(
                            '已提取音频。选中音频卡片，点「加入音轨」。',
                            'Audio extracted. Select the new card and choose Add to track.',
                          ),
                        ),
                      error =>
                        toast(
                          error instanceof Error
                            ? error.message
                            : msg('提取音频失败', 'Could not extract audio.'),
                        ),
                    )
                  }
                  onDownload={() => void generation.download(selected)}
                  onRemove={removeSelected}
                  partEdit={partEditOf(selected, generation)}
                  redraw={redrawOf(selected, project.cards, generation)}
                />
              )}
              <MultiSelectionBar
                selection={canvas.selection}
                cards={project.cards}
                enabled={isActive}
                busy={active}
                toast={toast}
                onAddShots={addToSequence}
                onArrange={arrangeCards}
              >
                <CompareModels
                  ids={canvas.selection.ids}
                  cards={project.cards}
                  generation={generation}
                  busy={active}
                  settings={() => openSettings()}
                />
                <ShotGrid
                  ids={canvas.selection.ids}
                  project={project}
                  getProject={getProject}
                  update={update}
                  generation={generation}
                  busy={active}
                  toast={toast}
                />
              </MultiSelectionBar>

              {!desktop && composer}
              <ZoomControl
                open={zoomOpen}
                onOpenChange={setZoomOpen}
                active={isActive}
                zoom={canvas.camera.zoom}
                onZoomBy={canvas.zoomBy}
                onZoomToPercent={canvas.zoomTo}
                onFit={() => canvas.fit()}
              />
              <div className="fo-canvas-hint">
                <span>{t('滚动平移')}</span>
                <i>·</i>
                <span>{t('⌘ / Ctrl + 滚轮缩放')}</span>
                <i>·</i>
                <span>{t('空格拖动画布')}</span>
              </div>
              <div className="fo-file-drop-hint">
                {t('松开，添加到画布')} <Icon name="upload" />
              </div>
            </main>
            <FilmTimeline
              active={isActive}
              onImportNarration={importNarration}
              collapsed={desktop && !timelineOpen}
              onToggle={desktop ? toggleTimeline : undefined}
              project={project}
              update={update}
              config={generation.config}
              toast={toast}
              onPreview={previewShot}
              onPlay={from => openPreview(undefined, from)}
              onToCanvas={() =>
                filmToCard({ project: projectRef.current, importFiles, update }).then(
                  () => toast('成片已放回画布，在成片卡片右边'),
                  error => toast(error instanceof Error ? error.message : '成片没有放回画布'),
                )
              }
            />
          </div>
          {desktop && (
            <aside className="fo-generation-sidebar" aria-label={t('生成面板')}>
              <header>
                <span>
                  <Icon name="sparkles" />
                  {t('生成')}
                </span>
                <span>⌘ ↵</span>
              </header>
              {composer}
            </aside>
          )}
        </div>
        <input
          ref={fileInput}
          type="file"
          className="fo-file-input"
          accept="image/*,video/*,audio/*"
          multiple
          hidden
          onChange={event => {
            if (event.target.files) void importFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <div
          className={`fo-toast${toastText ? ' is-visible' : ''}`}
          role="status"
          aria-live="polite"
        >
          {toastText}
        </div>
      </div>

      {!desktop && workflowPanel}
      {isActive && directorOpen && (
        <DirectorDialog
          project={project}
          update={update}
          config={generation.config}
          cards={
            canvas.selection.ids.length
              ? project.cards.filter(c => canvas.selection.ids.includes(c.id))
              : selected
                ? [selected]
                : []
          }
          note={project.notes?.find(n => n.id === notes.selected)}
          onSettings={() => openSettings('导演对话使用此处的供应商和 API Key。')}
          onClose={() => setDirectorOpen(false)}
        />
      )}
      {isActive && backupOpen && (
        <ProjectBackupDialog
          title={project.title}
          getProject={async () => {
            await Promise.all(pendingImports.current);
            return projectRef.current;
          }}
          onClose={() => setBackupOpen(false)}
        />
      )}
      {isActive && storyboard.dialog}
      {isActive && fineCutOpen && (
        <FineCut
          project={project}
          update={update}
          toast={toast}
          onClose={() => setFineCutOpen(false)}
        />
      )}
      {isActive && savingToWorld && (
        <SaveToWorld
          card={savingToWorld}
          project={project}
          update={update}
          toast={toast}
          onClose={() => setSavingToWorld(null)}
        />
      )}
      {isActive && trimming && (
        <TrimDialog
          card={trimming}
          onClose={() => setTrimming(null)}
          onCut={range =>
            trimVideoCard(trimming, range, {
              project: projectRef.current,
              importFiles,
              update,
            }).then(() =>
              toast(msg('已剪出新片段，放在原视频右边', 'Clip added beside the original video.')),
            )
          }
        />
      )}
      {isActive && preview && (
        <PreviewDialog
          items={preview.items}
          title={preview.title}
          sounds={preview.sounds}
          subtitles={preview.subtitles}
          start={preview.start}
          onClose={closePreview}
        />
      )}
      {isActive && consistencyOpen && (
        <ConsistencyDialog
          notes={project.consistency?.notes ?? ''}
          references={references}
          provider={generation.config.provider}
          onSave={notes =>
            update(draft => {
              const consistency = (draft.consistency ??= { notes: '', references: [] });
              consistency.notes = notes;
            })
          }
          onRemove={id =>
            update(draft => {
              if (draft.consistency)
                draft.consistency.references = draft.consistency.references.filter(
                  ref => ref !== id,
                );
            })
          }
          onClose={() => setConsistencyOpen(false)}
        />
      )}
      {isActive && reviewShot && onCloseReview && (
        <ReviewDialog
          project={project}
          update={update}
          initialShot={reviewShot}
          close={onCloseReview}
        />
      )}
      {isActive && exporting && (
        <ExportDialog
          shots={exporting.items}
          cards={project.cards}
          skipped={exporting.skipped}
          sounds={exporting.sounds}
          subtitles={exporting.subtitles}
          title={displayProjectTitle(project.title)}
          onClose={closeExport}
        />
      )}
      <APISettings
        open={isActive && settingsOpen}
        notice={settingsNotice}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsNotice('');
        }}
        config={generation.config}
        onChange={value => {
          const connected = !generation.config.key && Boolean(value.key);
          generation.setConfig(value);
          // Never start a paid request on save; return to the kept prompt instead.
          if (connected) {
            toast(
              generation.prompt.trim()
                ? t('已连接，提示词还在，点生成即可')
                : t('已连接，写下想法就能生成'),
            );
            requestAnimationFrame(() => promptRef.current?.focus());
          }
        }}
      />
      <HelpDialog
        open={isActive && helpOpen}
        onClose={() => setHelpOpen(false)}
        onShowIntro={onShowIntro}
      />
    </div>
  );
}
