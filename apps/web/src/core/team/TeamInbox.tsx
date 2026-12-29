import { useCallback, useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall } from '../../shell/settings/account';
import type { TeamDetail } from './teams';
import { nameOf, time } from './episodes';

export type Notice = {
  id: number;
  actor: number;
  kind: 'mention' | 'delivered' | 'redo' | 'asset';
  label: string;
  episode_id: string | null;
  number: number | null;
  at_ms: number | null;
  version: number;
  seen: boolean;
  created_at: string;
};
type Inbox = { items: Notice[]; unread: number };
export function useInbox(teamId: string) {
  const [data, setData] = useState<Inbox>({ items: [], unread: 0 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const load = useCallback(
    async (mark?: number | 'read') => {
      const request = ++latest.current;
      setBusy(true);
      try {
        const result = await accountCall<Inbox>(
          '/teams/' + teamId + '/notices' + (mark ? '/' + mark : ''),
          mark ? { method: 'PATCH', body: '{}' } : {},
        );
        if (latest.current !== request) return;
        setData(result);
        setError('');
      } catch (e) {
        if (latest.current !== request) return;
        setData({ items: [], unread: 0 });
        setError(
          e instanceof Error ? e.message : msg('无法加载通知', 'Could not load notifications.'),
        );
      } finally {
        if (latest.current === request) setBusy(false);
      }
    },
    [teamId],
  );
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'hidden') void load();
    };
    void load();
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [load]);
  return { data, load, busy, error };
}

const label = (kind: Notice['kind']) =>
  ({
    mention: msg('在审片意见中 @ 了你', 'mentioned you in a review'),
    delivered: msg('交付了镜头', 'delivered a shot'),
    redo: msg('要求重做镜头', 'requested a redo'),
    asset: msg('更新了团队资产', 'updated a team asset'),
  })[kind];
type Props = { team: TeamDetail; inbox: ReturnType<typeof useInbox>; open: (note: Notice) => void };
export default function TeamInbox({ team, inbox: { data, load, busy, error }, open }: Props) {
  return (
    <section className="fo-cut fo-inbox" aria-label={msg('通知中心', 'Notifications')}>
      <div className="fo-cut-row">
        <strong>{msg(`${data.unread} 条未读`, `${data.unread} unread`)}</strong>
        <button type="button" disabled={busy} onClick={() => void load()}>
          {msg('刷新', 'Refresh')}
        </button>
        <button type="button" disabled={busy || !data.unread} onClick={() => void load('read')}>
          {msg('全部标为已读', 'Mark all read')}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
      {!error && !data.items.length && !busy && (
        <p>
          {msg(
            '这里会显示提及、交付、重做和资产更新。',
            'Mentions, deliveries, redo requests and asset updates appear here.',
          )}
        </p>
      )}
      <ul>
        {data.items.map(note => (
          <li key={note.id} className={note.seen ? '' : 'is-new'}>
            <div>
              <strong>
                {nameOf(team, note.actor)} {label(note.kind)}
              </strong>
              <p>
                {note.label}
                {note.number !== null && msg(' · 镜头 ' + note.number, ' · Shot ' + note.number)}
                {' · v' + note.version}
                {note.at_ms !== null && ' · ' + time(note.at_ms)}
              </p>
              <time dateTime={note.created_at}>{new Date(note.created_at).toLocaleString()}</time>
            </div>
            {note.episode_id && (
              <button
                type="button"
                onClick={() => {
                  if (!note.seen) void load(note.id);
                  open(note);
                }}
              >
                {msg('查看镜头', 'Open shot')}
              </button>
            )}
            {!note.seen && (
              <button type="button" disabled={busy} onClick={() => void load(note.id)}>
                {msg('标为已读', 'Mark read')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
