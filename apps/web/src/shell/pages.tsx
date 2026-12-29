import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react';
import { msg } from '../i18n';

type PageModule<P> = { default: ComponentType<P> };

// Vite remembers a preloaded CSS URL even if the request failed. Retrying import() alone
// would then mount an unstyled page. Retry those links in place, preserving their base and nonce.
function retryStyle(link: HTMLLinkElement) {
  if (!link.isConnected) return;
  return new Promise<void>((resolve, reject) => {
    const copy = link.cloneNode() as HTMLLinkElement;
    copy.onload = () => resolve();
    copy.onerror = () => reject(new Error('Stylesheet unavailable'));
    link.replaceWith(copy);
  });
}

// Both routes can depend on the same stylesheet. A later navigation must also wait
// for a retry that was started on another page.
const failedStyles = new Set<HTMLLinkElement>();
let restoring: Promise<void> | undefined;

async function restoreStyles() {
  const previous = [...failedStyles];
  failedStyles.clear();
  const styles = await Promise.allSettled(previous.map(retryStyle));
  if (styles.some(style => style.status === 'rejected')) throw new Error('Stylesheet unavailable');
}

async function withStyles<T>(load: () => Promise<T>) {
  const remember = ({ target }: Event) => {
    if (target instanceof HTMLLinkElement && target.rel === 'stylesheet') failedStyles.add(target);
  };
  window.addEventListener('error', remember, true);
  try {
    if (!restoring && failedStyles.size)
      restoring = restoreStyles().finally(() => {
        restoring = undefined;
      });
    if (restoring) await restoring;
    return await load();
  } finally {
    window.removeEventListener('error', remember, true);
  }
}

/** Prefetch and first render share one download. Keep successes across route changes, not errors. */
export function deferredPage<P extends object>(load: () => Promise<PageModule<P>>) {
  let failures = 0;
  const listeners = new Set<() => void>();
  let state: PageModule<P> | 'loading' | 'failed' | 'reload' = 'loading';
  let pending: Promise<PageModule<P> | null> | undefined;
  const snapshot = () => state;
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }
  function publish(next: typeof state) {
    state = next;
    listeners.forEach(listener => listener());
  }

  // Opening the same project again can start another download without changing its URL.
  // Notify the mounted page even when the retry came from an agent or the lobby.
  function preload() {
    if (pending) return pending;
    pending = withStyles(load).then(
      page => {
        publish(page);
        return page;
      },
      () => {
        pending = undefined;
        publish(++failures > 1 ? 'reload' : 'failed');
        return null;
      },
    );
    publish('loading');
    return pending;
  }

  function useReady() {
    return typeof useSyncExternalStore(subscribe, snapshot) === 'object';
  }

  function Page(props: P & { active?: boolean }) {
    const page = useSyncExternalStore(subscribe, snapshot);
    const visible = props.active !== false;
    const ready = typeof page === 'object';
    const [mounted, setMounted] = useState(visible && ready);
    useEffect(() => {
      if (visible) void preload();
    }, [visible]);
    useEffect(() => {
      if (visible && ready) setMounted(true);
    }, [visible, ready]);

    // Do not mount a late result behind the lobby. Once shown, the editor hides itself.
    if (!visible && !mounted) return null;
    if (ready) return <page.default {...props} />;
    return <Status />;
  }

  function Status() {
    const page = useSyncExternalStore(subscribe, snapshot);
    if (typeof page === 'object') return null;
    return page !== 'loading' ? (
      <div className="fo-page-status" role="alert">
        <span>
          {msg(
            '页面加载失败，请检查网络后重试。',
            'Could not load the page. Check your connection and try again.',
          )}
        </span>
        <button type="button" onClick={() => void preload()}>
          {msg('重试', 'Retry')}
        </button>
        {page === 'reload' && (
          <>
            <span>
              {msg(
                '如果重试无效，可刷新页面。未保存的修改和临时密钥会丢失。',
                'If retrying does not work, reload the page. Unsaved changes and temporary keys will be lost.',
              )}
            </span>
            <button type="button" onClick={() => window.location.reload()}>
              {msg('刷新页面', 'Reload page')}
            </button>
          </>
        )}
      </div>
    ) : (
      <div className="fo-page-status" role="status">
        {msg('正在加载…', 'Loading…')}
      </div>
    );
  }

  return { Page, preload, useReady, Status };
}

export const {
  Page: Studio,
  preload: preloadStudio,
  useReady: useStudioReady,
  Status: StudioStatus,
} = deferredPage(() => import('../core/Studio'));
export const { Page: Lobby, preload: preloadLobby } = deferredPage(() => import('./lobby/Lobby'));
