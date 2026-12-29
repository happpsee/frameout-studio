import { useCallback, useEffect, useRef, useState } from 'react';
import { isDesktop } from '../../platform';
import type { ProjectState } from '../../types';
import { editorText as t, type EditorMessage } from '../editor-text';
import { flushDesktopStorage, lastStoredWrite } from './desktop-storage';
import { usesServerStorage } from './server-storage';

const FAILED = '保存不可用 · 请先下载重要的图片和视频';

/** Keep the debounce, explicit saves and navigation tied to the same immutable project snapshot. */
export function useWorkspaceSave(
  key: string,
  project: ProjectState,
  projectRef: { readonly current: ProjectState },
  saveProject: (project: ProjectState) => void | Promise<void>,
) {
  const server = usesServerStorage();
  const savedLabel = isDesktop() ? '已保存到本机' : server ? '已保存到服务器' : '已保存到此浏览器';
  // Read-only opens need no PUT. A quick reopen can still be waiting on the previous editor.
  const [opening] = useState(() => (server ? lastStoredWrite(key) : 'saved'));
  const lastSave = useRef<{ project: ProjectState; saved: boolean } | null>(
    server ? { project, saved: opening === 'saved' } : null,
  );
  const [saveStatus, setSaveStatus] = useState<EditorMessage>(
    opening === 'saved' ? savedLabel : opening === 'failed' ? FAILED : '正在保存',
  );
  useEffect(() => {
    if (typeof opening === 'string') return;
    const attempt = lastSave.current!;
    let active = true;
    const finish = (saved: boolean) => {
      if (!active || lastSave.current !== attempt) return;
      attempt.saved = saved;
      if (attempt.project === projectRef.current) setSaveStatus(saved ? savedLabel : FAILED);
    };
    void opening.then(
      () => finish(true),
      () => finish(false),
    );
    return () => {
      active = false;
    };
  }, [opening, savedLabel, projectRef]);
  const persist = useCallback(
    async (reason: 'auto' | 'flush' | 'unmount' = 'auto') => {
      const project = projectRef.current;
      if (server && lastSave.current?.project === project) {
        if (reason !== 'flush' || lastSave.current.saved) return;
        const pending = lastStoredWrite(key);
        if (typeof pending !== 'string') return pending;
      }
      const attempt = { project, saved: false };
      lastSave.current = attempt;
      const current = () =>
        reason !== 'unmount' &&
        lastSave.current === attempt &&
        attempt.project === projectRef.current;
      try {
        // Keep localStorage synchronous on pagehide; only bridge writes are asynchronous.
        const write = saveProject(project);
        if (write) {
          if (current()) setSaveStatus('正在保存');
          await write;
        }
        attempt.saved = true;
        if (current())
          setSaveStatus(
            project.cards.some(card => card.sessionOnly)
              ? '已保存 · 部分素材仅本次可用'
              : savedLabel,
          );
      } catch (error) {
        if (current()) setSaveStatus(FAILED);
        throw error;
      }
    },
    [key, saveProject, savedLabel, server, projectRef],
  );
  const flush = useCallback(async () => {
    await persist('flush');
    await flushDesktopStorage();
    if (isDesktop() && projectRef.current.cards.some(card => card.sessionOnly))
      throw new Error(t('部分素材未保存到本机'));
  }, [persist, projectRef]);
  useEffect(() => {
    if (server && lastSave.current?.project === project) return;
    setSaveStatus('正在保存');
    const timer = setTimeout(() => void persist().catch(() => {}), 300);
    return () => clearTimeout(timer);
  }, [project, persist, server]);
  useEffect(() => {
    // The storage queue cannot see an edit during the debounce interval or after a failure.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!lastSave.current?.saved || lastSave.current.project !== projectRef.current)
        event.preventDefault();
    };
    const save = () => void persist().catch(() => {});
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save();
    };
    if (server) window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      void persist('unmount').catch(() => {});
      if (server) window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [persist, server, projectRef]);
  // A revived blob URL is local to the page and never enters the saved file.
  const hydrated = useCallback(
    (before: ProjectState) => {
      if (lastSave.current?.project === before) lastSave.current.project = projectRef.current;
    },
    [projectRef],
  );
  return { saveStatus: t(saveStatus), flush, hydrated };
}
