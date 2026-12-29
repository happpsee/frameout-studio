import { useCallback, useEffect, useRef, useState } from 'react';
import type { browserSnapshot } from './browser-snapshot';
import { msg } from '../../i18n';
import { isDesktop } from '../../platform';
import type { ProjectState } from '../../types';
import { editorText as t, type EditorMessage } from '../editor-text';
import { flushDesktopStorage, lastStoredWrite, ProjectConflict } from './desktop-storage';
import { usesServerStorage } from './server-storage';

const CONFLICT = '保存冲突 · 当前修改未上传';
const FAILED = '保存不可用 · 请先下载重要的图片和视频';

/** Keep the debounce, explicit saves and navigation tied to the same immutable project snapshot. */
export function useWorkspaceSave(
  key: string,
  project: ProjectState,
  projectRef: { readonly current: ProjectState },
  saveProject: (project: ProjectState, current: () => boolean) => void | Promise<void>,
  browser?: ReturnType<typeof browserSnapshot>,
) {
  const server = usesServerStorage();
  const protectedSave = server || !!browser;
  const savedLabel = isDesktop() ? '已保存到本机' : server ? '已保存到服务器' : '已保存到此浏览器';
  // Read-only opens need no PUT. A quick reopen can still be waiting on the previous editor.
  const [opening] = useState(() => (server ? lastStoredWrite(key) : 'saved'));
  const lastSave = useRef<{ project: ProjectState; saved: boolean } | null>(
    protectedSave ? { project, saved: opening === 'saved' } : null,
  );
  const [saveStatus, setSaveStatus] = useState<EditorMessage>(
    opening === 'saved'
      ? savedLabel
      : opening === 'conflict'
        ? CONFLICT
        : opening === 'failed'
          ? FAILED
          : '正在保存',
  );
  useEffect(() => {
    if (typeof opening === 'string') return;
    const attempt = lastSave.current!;
    let active = true;
    const finish = (saved: boolean, error?: unknown) => {
      if (!active || lastSave.current !== attempt) return;
      attempt.saved = saved;
      if (attempt.project === projectRef.current)
        setSaveStatus(saved ? savedLabel : error instanceof ProjectConflict ? CONFLICT : FAILED);
    };
    void opening.then(
      () => finish(true),
      error => finish(false, error),
    );
    return () => {
      active = false;
    };
  }, [opening, savedLabel, projectRef]);
  const persist = useCallback(
    async (reason: 'auto' | 'flush' | 'unmount' = 'auto') => {
      const project = projectRef.current;
      // Explicit browser flushes also split embedded versions after a past quota failure.
      if (browser && lastSave.current?.saved && lastSave.current.project === project) {
        if (reason !== 'flush' || !browser.hasInlineVersions()) return;
      }
      if (server && lastSave.current?.project === project) {
        if (reason !== 'flush' || lastSave.current.saved) return;
        const pending = lastStoredWrite(key);
        if (typeof pending !== 'string') return pending;
      }
      const attempt = { project, saved: false };
      lastSave.current = attempt;
      const latest = () => lastSave.current === attempt && attempt.project === projectRef.current;
      const current = () => reason !== 'unmount' && latest();
      try {
        // Keep localStorage synchronous on pagehide; only bridge writes are asynchronous.
        const write = saveProject(project, latest);
        if (write) {
          if (current()) setSaveStatus(previous => (previous === CONFLICT ? previous : '正在保存'));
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
        if (current()) setSaveStatus(error instanceof ProjectConflict ? CONFLICT : FAILED);
        throw error;
      }
    },
    [key, saveProject, savedLabel, server, browser, projectRef],
  );
  const flush = useCallback(async () => {
    await persist('flush');
    await flushDesktopStorage();
    if (isDesktop() && projectRef.current.cards.some(card => card.sessionOnly))
      throw new Error(t('部分素材未保存到本机'));
  }, [persist, projectRef]);
  useEffect(() => {
    if (protectedSave && lastSave.current?.project === project) return;
    setSaveStatus(previous => (previous === CONFLICT ? previous : '正在保存'));
    const timer = setTimeout(() => void persist().catch(() => {}), 300);
    return () => clearTimeout(timer);
  }, [project, persist, protectedSave]);
  useEffect(() => {
    // The storage queue cannot see an edit during the debounce interval or after a failure.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      // A local save is synchronous. A conflict or quota failure still needs a close guard.
      if (browser) void persist().catch(() => {});
      if (!lastSave.current?.saved || lastSave.current.project !== projectRef.current)
        event.preventDefault();
    };
    const save = () => void persist().catch(() => {});
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save();
    };
    if (protectedSave) window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      void persist('unmount').catch(() => {});
      if (protectedSave) window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [persist, browser, protectedSave, projectRef]);
  const allowed = useRef<ProjectState | null>(null);
  const allowLeave = useCallback(() => {
    if (!browser || allowed.current === projectRef.current) return true;
    // Local writes finish before persist returns. Check once more even inside the debounce.
    void persist().catch(() => {});
    if (lastSave.current?.saved && lastSave.current.project === projectRef.current) return true;
    if (
      !window.confirm(
        msg(
          '当前修改还没有保存。离开可能丢失草稿。选择“取消”返回画布备份，确定要离开吗？',
          'Changes are unsaved. Leaving may discard this draft. Cancel to go back and make a backup. Leave anyway?',
        ),
      )
    )
      return false;
    allowed.current = projectRef.current;
    return true;
  }, [browser, persist, projectRef]);
  // A revived blob URL is local to the page and never enters the saved file.
  const hydrated = useCallback(
    (before: ProjectState) => {
      if (lastSave.current?.project === before) lastSave.current.project = projectRef.current;
    },
    [projectRef],
  );
  return {
    saveStatus: t(
      browser && saveStatus === CONFLICT ? '保存冲突 · 当前修改未写入浏览器' : saveStatus,
    ),
    saveConflict: saveStatus === CONFLICT,
    allowLeave,
    flush,
    hydrated,
  };
}
