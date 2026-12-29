import { useEffect, useState } from 'react';
import { getLocale, msg } from '../../i18n';
import { accountCall } from './account';
import './FilmShares.css';

export interface FilmLink {
  id: string;
  title: string;
  url: string;
  created_at: string;
  expires_at?: string | null;
  expired?: boolean;
}

type LinkList = { shares: FilmLink[]; enabled?: boolean };

// Refresh when a suspended tab resumes, too. A long lifetime can exceed setTimeout's limit.
function useExpiry(deadline: number, alreadyExpired = false) {
  const [now, setNow] = useState(Date.now);
  const expired = alreadyExpired || deadline <= now;
  useEffect(() => {
    if (expired || !Number.isFinite(deadline)) return;
    const update = () => setNow(Date.now());
    const timer = window.setTimeout(update, Math.min(deadline - Date.now(), 2_147_483_647));
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pageshow', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('pageshow', update);
    };
  }, [deadline, expired, now]);
  return expired;
}

function Lifetime({ value, expired }: { value?: string | null; expired: boolean }) {
  const dated = !!value && Number.isFinite(Date.parse(value));
  const label = expired
    ? msg('已过期', 'Expired')
    : dated
      ? msg('到期时间', 'Expires')
      : value == null
        ? msg('长期有效', 'No expiry')
        : msg('到期时间未知', 'Expiry unknown');
  return (
    <span className={expired ? 'is-expired' : undefined}>
      {label}{' '}
      {dated && (
        <time dateTime={value}>
          {new Date(value).toLocaleString(getLocale(), {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZoneName: 'short',
          })}
        </time>
      )}
    </span>
  );
}

export function ShareActions({
  link,
  enabled = true,
  removed,
}: {
  link: FilmLink;
  enabled?: boolean;
  removed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<'copied' | 'manual' | 'failed'>();
  const [confirm, setConfirm] = useState(false);
  const deadline = link.expires_at == null ? Infinity : Date.parse(link.expires_at);
  const expired = useExpiry(deadline, link.expired);
  const available =
    enabled && !expired && !Number.isNaN(deadline) && /^https?:\/\//i.test(link.url);
  async function copy() {
    if (!available || deadline <= Date.now()) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setNote('copied');
    } catch {
      setNote('manual');
    }
  }
  async function revoke() {
    setBusy(true);
    setNote(undefined);
    try {
      await accountCall('/shares/' + link.id, { method: 'DELETE' });
      removed();
    } catch {
      setNote('failed');
      setBusy(false);
    }
  }
  return (
    <div className="fo-share-link">
      <strong>{link.title}</strong>
      <div className="fo-share-dates">
        <span>
          {msg('创建于', 'Created')}{' '}
          <time dateTime={link.created_at}>
            {new Date(link.created_at).toLocaleDateString(getLocale())}
          </time>
        </span>
        <Lifetime value={link.expires_at} expired={expired} />
      </div>
      {available && (
        <a href={link.url} target="_blank" rel="noreferrer">
          {link.url}
        </a>
      )}
      {expired ? (
        <span>
          {msg('撤回分享可清理这条记录。', 'Revoke this link to remove the expired entry.')}
        </span>
      ) : (
        enabled &&
        !available && <span>{msg('分享链接暂不可用。', 'This link is unavailable.')}</span>
      )}
      <div className="fo-share-actions">
        {confirm ? (
          <>
            <span>
              {available
                ? msg('撤回后，原链接将失效。', 'The link will stop working.')
                : msg('撤回后将移除这条分享记录。', 'Revoking removes this entry.')}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirm(false);
                setNote(undefined);
              }}
            >
              {msg('取消', 'Cancel')}
            </button>
            <button
              className="fo-share-danger"
              type="button"
              disabled={busy}
              onClick={() => void revoke()}
            >
              {msg('确认撤回', 'Confirm revocation')}
            </button>
          </>
        ) : (
          <>
            {available && (
              <button type="button" onClick={() => void copy()}>
                {msg('复制链接', 'Copy link')}
              </button>
            )}
            <button type="button" onClick={() => setConfirm(true)}>
              {msg('撤回分享', 'Revoke link')}
            </button>
          </>
        )}
      </div>
      {note === 'failed' && (
        <span role="alert">
          {msg('未能撤回分享，请重试。', 'Could not revoke the link. Try again.')}
        </span>
      )}
      {available && !confirm && note && (
        <span role="status">
          {note === 'copied'
            ? msg('链接已复制', 'Link copied')
            : msg('请手动复制上方链接', 'Copy the link above manually')}
        </span>
      )}
    </div>
  );
}

function MyLinks() {
  const [list, setList] = useState<LinkList | 'error'>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void accountCall<LinkList>('/shares', { signal }).then(
      data => {
        if (!signal.aborted) setList(Array.isArray(data?.shares) ? data : 'error');
      },
      () => {
        if (!signal.aborted) setList('error');
      },
    );
    return () => controller.abort();
  }, [attempt]);
  if (!list) return <p role="status">{msg('正在读取…', 'Loading…')}</p>;
  if (list === 'error')
    return (
      <div className="fo-share-actions">
        <span role="alert">{msg('无法读取分享记录。', 'Could not load your film links.')}</span>
        <button
          type="button"
          onClick={() => {
            setList(undefined);
            setAttempt(value => value + 1);
          }}
        >
          {msg('重试', 'Retry')}
        </button>
      </div>
    );
  return (
    <>
      {list.enabled === false ? (
        <p role="status">
          {msg(
            '成片分享暂不可用。已有分享仍可撤回。',
            'Film sharing is unavailable. You can still revoke existing links.',
          )}
        </p>
      ) : (
        !list.shares.length && <p>{msg('暂无有效的分享链接', 'No active links')}</p>
      )}
      {list.shares.map(link => (
        <ShareActions
          key={link.id}
          link={link}
          enabled={list.enabled}
          removed={() =>
            setList(old =>
              old && old !== 'error'
                ? { ...old, shares: old.shares.filter(item => item.id !== link.id) }
                : old,
            )
          }
        />
      ))}
    </>
  );
}

export default function FilmShares() {
  const [open, setOpen] = useState(false);
  return (
    <details className="fo-film-shares" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{msg('我的成片分享', 'My film links')}</summary>
      {open && <MyLinks />}
    </details>
  );
}
