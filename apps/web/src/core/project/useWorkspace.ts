import { msg } from '../../i18n';
import { editorText as t, type EditorMessage } from '../editor-text';
import { useCallback, useEffect, useRef, useState } from 'react';
import { produce } from 'immer';
import type { ProjectState, UpdateProject } from '../../types';
import {
  initialState,
  normalizeProjectTitle,
  restoreProject,
  serializeCheckpoints,
  serializeProject,
  serializeWorkspace,
  uid,
} from './project';
import { findProject, projectDataKeys } from './projects';
import { getMedia } from './media-store';
import { flushDesktopStorage, readStoredValue, writeStoredValue } from './desktop-storage';
import { recordEvent } from '../generation/workflow';
import { isDesktop } from '../../platform';
import { useProjectSync } from './useProjectSync';
import { projectCost, totalCost } from '../generation/pricing';
import { withUsage } from '../generation/usage-history';
import { usesServerStorage } from './server-storage';

/**
 * Everything an edit can change, which undo puts back: the whole project except where the canvas
 * is looking, and the version list and running plan, which have their own history.
 */
const UNDOABLE = [
  'production',
  'world',
  'title',
  'selected',
  'cards',
  'sequence',
  'notes',
  'sounds',
  'music',
  'subtitles',
  'reviews',
  'consistency',
  'film',
  'discardedCost',
] as const satisfies readonly (keyof ProjectState)[];
type Snapshot = Pick<ProjectState, (typeof UNDOABLE)[number]>;
// Project states are immutable (Immer), so undo entries can share them instead of copying.
// Every key is written, absent ones as undefined, so undoing also takes back what an edit added.
const snapshot = (project: ProjectState): Snapshot =>
  Object.fromEntries(UNDOABLE.map(key => [key, project[key]])) as Snapshot;
type StoredWrite = { value: string; after?: Promise<void>; pending?: Promise<void> };
function restore(projectId: string): ProjectState {
  const project = restoreSaved(projectDataKeys(projectId));
  // A rename made in the project list while the project was closed is the newer name.
  const title = findProject(projectId)?.title;
  return title && title !== project.title ? { ...project, title } : project;
}
function restoreSaved(keys: { project: string; checkpoints: string }): ProjectState {
  const raw = readStoredValue(keys.project);
  try {
    const saved = JSON.parse(raw || 'null');
    if (raw && (saved?.version !== 1 || !Array.isArray(saved.cards))) keepDamaged(keys, raw);
    // Older saves (and a fallback after a failed snapshot write) keep versions inside the project.
    if (saved && typeof saved === 'object' && !Array.isArray(saved.checkpoints)) {
      try {
        const checkpoints = JSON.parse(readStoredValue(keys.checkpoints) || 'null');
        if (Array.isArray(checkpoints)) saved.checkpoints = checkpoints;
      } catch {
        /* A damaged version list must not discard the project. */
      }
    }
    return restoreProject(saved);
  } catch {
    if (raw) keepDamaged(keys, raw);
    return initialState();
  }
}
/** Autosave will replace a project that cannot be read; keep a copy of it first. */
function keepDamaged(keys: { project: string }, raw: string) {
  try {
    void writeStoredValue(keys.project + '-damaged', raw)?.catch(() => {});
  } catch {
    /* Storage is full; nothing more can be done here. */
  }
}

/** The open project's contents, undo history and autosave. Mount once per project. */
export function useWorkspace(projectId: string) {
  const [project, setProject] = useState(() => restore(projectId));
  const [keys] = useState(() => projectDataKeys(projectId));
  const projectRef = useRef(project);
  const savedLabel = isDesktop()
    ? '已保存到本机'
    : usesServerStorage()
      ? '已保存到服务器'
      : '已保存到此浏览器';
  const [saveStatus, setSaveStatus] = useState<EditorMessage>(savedLabel);
  const undoStack = useRef<Snapshot[]>([]);
  const redoStack = useRef<Snapshot[]>([]);
  const hydratedMedia = useRef(new Map<string, string>());
  const [, renderHistory] = useState(0);
  const update: UpdateProject = useCallback((recipe, record = true) => {
    const before = projectRef.current;
    const next = withUsage(produce(before, recipe), before);
    if (next === projectRef.current) return;
    if (record) {
      undoStack.current.push(snapshot(projectRef.current));
      if (undoStack.current.length > 200) undoStack.current.shift();
      redoStack.current = [];
    }
    projectRef.current = next;
    setProject(next);
  }, []);
  const history = useCallback((redo: boolean) => {
    const from = redo ? redoStack.current : undoStack.current;
    const to = redo ? undoStack.current : redoStack.current;
    const next = from.pop();
    if (!next) return;
    to.push(snapshot(projectRef.current));
    const cards = next.cards.map(card => {
      const src = card.mediaId && hydratedMedia.current.get(card.mediaId);
      return src && (card.src !== src || card.missingMedia)
        ? { ...card, src, missingMedia: false }
        : card;
    });
    const value = { ...projectRef.current, ...next, cards };
    projectRef.current = value;
    setProject(value);
    renderHistory(n => n + 1);
  }, []);
  /** Renames the project as one undo step; an unchanged name records nothing. */
  const renameProject = useCallback(
    (value: string) => {
      const title = normalizeProjectTitle(value);
      update(draft => {
        draft.title = title;
      });
    },
    [update],
  );
  const createCheckpoint = useCallback(
    (name: string) => {
      if (projectRef.current.cards.some(card => card.sessionOnly))
        throw new Error(t('请先保存或移除仅本次可用的素材，再创建版本'));
      const checkpoint = {
        id: uid(),
        name: name.trim().slice(0, 80) || t('手动版本'),
        createdAt: Date.now(),
        state: serializeWorkspace(projectRef.current),
      };
      update(draft => {
        draft.checkpoints = [...(draft.checkpoints || []), checkpoint].slice(-8);
      }, false);
      return checkpoint.id;
    },
    [update],
  );
  const restoreCheckpoint = useCallback(
    (id: string) => {
      const checkpoint = projectRef.current.checkpoints?.find(item => item.id === id);
      if (!checkpoint) throw new Error(t('该版本已不可用'));
      const restored = restoreProject(checkpoint.state);
      createCheckpoint('恢复前自动备份');
      // Money spent stays spent: what the version's canvas does not hold is counted as discarded.
      const spent = totalCost(projectRef.current);
      update(draft => {
        Object.assign(draft, {
          title: restored.title,
          camera: restored.camera,
          selected: restored.selected,
          cards: restored.cards,
          sequence: restored.sequence,
          notes: restored.notes,
          production: restored.production,
          sounds: restored.sounds,
          music: restored.music,
          subtitles: restored.subtitles,
          reviews: restored.reviews,
          film: restored.film,
          discardedCost:
            Math.max(0, Math.round((spent - projectCost(restored.cards)) * 100) / 100) || undefined,
        });
        // Versions saved before references were kept in them leave the current ones as they are.
        if (restored.consistency) draft.consistency = restored.consistency;
        // Likewise the world and cast: older versions without them keep the current ones.
        if (restored.world) draft.world = restored.world;
        if (draft.workflow) {
          draft.workflow.status = 'paused';
          for (const step of draft.workflow.steps) {
            if (step.outputCardId && !restored.cards.some(card => card.id === step.outputCardId)) {
              step.status = 'cancelled';
              step.error = t('此步骤的素材已随版本切换移出画布');
            }
          }
          recordEvent(
            draft.workflow,
            msg(`已恢复版本 ${checkpoint.name}`, `Restored version ${checkpoint.name}`),
          );
        }
      });
    },
    [update, createCheckpoint],
  );
  const written = useRef(new Map<string, StoredWrite>());
  const savedCheckpoints = useRef<ProjectState['checkpoints']>(undefined);
  const writeChanged = useCallback(
    (key: string, value: string, after?: Promise<void>, fallback?: () => string) => {
      const previous = written.current.get(key);
      if (previous?.value === value && (!after || previous.after === after))
        return previous.pending;
      const entry: StoredWrite = { value, after };
      const write = writeStoredValue(key, value, after, fallback);
      written.current.set(key, entry);
      if (write)
        entry.pending = write.then(
          () => {
            entry.pending = undefined;
          },
          error => {
            if (written.current.get(key) === entry) written.current.delete(key);
            throw error;
          },
        );
      return entry.pending;
    },
    [],
  );
  const recordSave = useProjectSync(projectId, projectRef, update);
  const writeProject = useCallback(
    (project: ProjectState, workspace: ProjectState): void | Promise<void> => {
      const checkpoints = project.checkpoints;
      const inline = () =>
        JSON.stringify({ ...workspace, checkpoints: serializeCheckpoints(checkpoints) });
      const versions = written.current.get(keys.checkpoints);
      let pending = versions?.pending;
      if (!versions || checkpoints !== savedCheckpoints.current) {
        try {
          pending = writeChanged(
            keys.checkpoints,
            JSON.stringify(serializeCheckpoints(checkpoints)),
          );
          savedCheckpoints.current = checkpoints;
        } catch (error) {
          writeChanged(keys.project, inline());
          throw error;
        }
      }
      // Queue the main file immediately so later edits cannot pass it, and reopening sees it.
      // Until the versions are durable every edit needs the same dependency and its own fallback.
      return writeChanged(keys.project, JSON.stringify(workspace), pending, pending && inline);
    },
    [writeChanged, keys],
  );
  const saveProject = useCallback((): void | Promise<void> => {
    const project = projectRef.current;
    const workspace = serializeProject({ ...project, checkpoints: undefined });
    const write = writeProject(project, workspace);
    recordSave(project, workspace);
    return write;
  }, [writeProject, recordSave]);
  const flush = useCallback(async () => {
    await saveProject();
    await flushDesktopStorage();
    if (isDesktop() && projectRef.current.cards.some(card => card.sessionOnly))
      throw new Error(t('部分素材未保存到本机'));
  }, [saveProject]);
  const persist = useCallback(
    (report = true) => {
      const snapshot = projectRef.current;
      const success = () => {
        if (report && snapshot === projectRef.current)
          setSaveStatus(
            snapshot.cards.some(card => card.sessionOnly)
              ? '已保存 · 部分素材仅本次可用'
              : savedLabel,
          );
      };
      const failure = () => {
        if (report && snapshot === projectRef.current)
          setSaveStatus('保存不可用 · 请先下载重要的图片和视频');
      };
      try {
        const write = saveProject();
        if (write) void write.then(success, failure);
        else success();
      } catch {
        failure();
      }
    },
    [saveProject, savedLabel],
  );
  useEffect(() => {
    setSaveStatus('正在保存');
    const timer = setTimeout(persist, 300);
    return () => clearTimeout(timer);
  }, [project, persist]);
  useEffect(() => {
    const save = () => persist(false);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save();
    };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      save();
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [persist]);
  const missingMediaKey = project.cards
    .filter(card => card.mediaId && card.missingMedia)
    .map(card => `${card.id}:${card.mediaId}`)
    .join('|');
  useEffect(() => {
    let cancelled = false;
    const pending = projectRef.current.cards.filter(card => card.mediaId && card.missingMedia);
    void Promise.all(
      pending.map(async card => {
        try {
          const blob = await getMedia(card.mediaId!);
          if (cancelled || !blob) return;
          const previous = hydratedMedia.current.get(card.mediaId!);
          const url = previous || URL.createObjectURL(blob);
          hydratedMedia.current.set(card.mediaId!, url);
          update(draft => {
            const target = draft.cards.find(c => c.id === card.id && c.mediaId === card.mediaId);
            if (target) {
              target.src = url;
              target.missingMedia = false;
            }
          }, false);
        } catch {
          /* Leave a visible missing-media placeholder. */
        }
      }),
    );
    return () => {
      cancelled = true;
    };
  }, [update, missingMediaKey]);
  useEffect(
    () => () => {
      hydratedMedia.current.forEach(url => URL.revokeObjectURL(url));
      hydratedMedia.current.clear();
    },
    [],
  );
  return {
    project,
    projectRef,
    update,
    undo: useCallback(() => history(false), [history]),
    redo: useCallback(() => history(true), [history]),
    canUndo: undoStack.current.length > 0,
    canRedo: redoStack.current.length > 0,
    saveStatus: t(saveStatus),
    flush,
    renameProject,
    createCheckpoint,
    restoreCheckpoint,
  };
}
