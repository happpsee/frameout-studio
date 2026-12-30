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

// Vite names the two route-specific stylesheets after their chunks. All other
// styles can be shared. Wait for each shared retry, even across navigation.
type RouteChunk = 'Studio' | 'Lobby';
const failedStyles = new Map<HTMLLinkElement, Promise<void> | undefined>();

async function withStyles<T>(load: () => Promise<T>, route?: RouteChunk) {
  const remember = ({ target }: Event) => {
    if (
      target instanceof HTMLLinkElement &&
      target.rel === 'stylesheet' &&
      !failedStyles.has(target)
    )
      failedStyles.set(target, undefined);
  };
  window.addEventListener('error', remember, true);
  try {
    const repairs = [];
    for (const [link, pending] of failedStyles) {
      const owner = /\/(Studio|Lobby)-[\w-]+\.css(?:[?#]|$)/.exec(link.href)?.[1];
      if (owner && route && owner !== route) continue;
      const repair =
        pending ?? Promise.resolve(retryStyle(link)).finally(() => failedStyles.delete(link));
      failedStyles.set(link, repair);
      repairs.push(repair);
    }
    if (repairs.length && (await Promise.allSettled(repairs)).some(r => r.status === 'rejected'))
      throw new Error('Stylesheet unavailable');
    return await load();
  } finally {
    window.removeEventListener('error', remember, true);
  }
}

/** Prefetch and first render share one download. Keep successes across route changes, not errors. */
export function deferredPage<P extends object>(
  load: () => Promise<PageModule<P>>,
  route?: RouteChunk,
) {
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
    pending = withStyles(load, route).then(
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

  function Status({ onBack }: { onBack?: () => void }) {
    const page = useSyncExternalStore(subscribe, snapshot);
    if (typeof page === 'object') return null;
    const back = onBack && (
      <button type="button" onClick={onBack}>
        {msg('返回项目列表', 'Back to projects')}
      </button>
    );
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
        {back}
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
        {onBack ? msg('正在加载编辑器…', 'Loading editor…') : msg('正在加载…', 'Loading…')}
        {back}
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
} = deferredPage(() => import('../core/Studio'), 'Studio');
export const { Page: Lobby, preload: preloadLobby } = deferredPage(
  () => import('./lobby/Lobby'),
  'Lobby',
);
