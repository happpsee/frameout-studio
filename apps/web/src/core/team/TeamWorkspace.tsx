import { type ReactNode, useEffect, useState } from 'react';
import { accountSnapshot } from '../../shell/settings/account';
import { msg } from '../../i18n';
import TeamInbox, { type Notice, useInbox } from './TeamInbox';
import TeamEpisodes from './TeamEpisodes';
import type { ReviewDraft } from './EpisodeReview';
import SeriesAccess from './SeriesAccess';
import { loadSeries, type Series } from './series-access';
import { refreshMembers, type TeamDetail } from './teams';
import './series.css';

type Tab = 'members' | 'episodes' | 'series' | 'notices';
type View = { tab: Tab; target?: Notice };
type Editor = { team: TeamDetail; series: Series[] };

function useSeries(team: TeamDetail, view: View) {
  const [editor, setEditor] = useState<Editor>();
  const [cuts, setCuts] = useState<Series[]>([]);
  const [result, setResult] = useState<{ view: View; failed: boolean }>();
  useEffect(() => {
    if (view.tab !== 'series' && view.tab !== 'episodes') return;
    let active = true;
    const { sessionId } = accountSnapshot();
    const current = () => active && accountSnapshot().sessionId === sessionId;
    async function load() {
      try {
        const [items, people] = await Promise.all([
          loadSeries(team.id),
          view.tab === 'series' ? refreshMembers(team.id) : undefined,
        ]);
        if (!current()) return;
        if (people && !people.owner) {
          setEditor(undefined);
          setResult({ view, failed: true });
          return;
        }
        if (people) setEditor({ team: people, series: items });
        else setCuts(items);
        setResult({ view, failed: false });
      } catch (error) {
        if (!current()) return;
        const { status } = (error ?? {}) as { status?: number };
        if (status === 401 || status === 403 || status === 404) setEditor(undefined);
        setResult({ view, failed: true });
      }
    }
    void load();
    return () => void (active = false);
  }, [view, team.id]);
  return {
    editor,
    cuts,
    status: result?.view !== view ? 'loading' : result.failed ? 'error' : 'ready',
    change: (series: Series[]) => setEditor(prev => prev && { ...prev, series }),
  };
}

export default function TeamWorkspace({
  team,
  onReopenMembers,
  children,
}: {
  team: TeamDetail;
  onReopenMembers: () => void;
  children: ReactNode;
}) {
  const [view, open] = useState<View>({ tab: 'members' });
  const { tab, target } = view;
  const [saving, setSaving] = useState(false);
  // Keep private notes for this team visit, but let the player and its media unmount.
  const [reviews] = useState(() => new Map<string, ReviewDraft>());
  const { editor, cuts, status, change } = useSeries(team, view);
  const inbox = useInbox(team.id);
  const retry = () => open({ ...view });
  return (
    <>
      <nav className="fo-cut-row fo-cut-tabs" aria-label={msg('团队工作区', 'Team workspace')}>
        <button
          type="button"
          disabled={saving}
          aria-pressed={tab === 'members'}
          onClick={() => {
            if (tab !== 'members') onReopenMembers();
            open({ tab: 'members' });
          }}
        >
          {msg('成员管理', 'Members')}
        </button>
        <button
          type="button"
          disabled={saving}
          aria-pressed={tab === 'episodes'}
          onClick={() => {
            if (tab !== 'episodes') open({ tab: 'episodes' });
          }}
        >
          {msg('分集成片', 'Episode cuts')}
        </button>
        {team.owner && (
          <button
            type="button"
            disabled={saving}
            aria-pressed={tab === 'series'}
            onClick={() => open({ tab: 'series' })}
          >
            {msg('剧集权限', 'Series access')}
          </button>
        )}
        <button
          type="button"
          disabled={saving}
          aria-pressed={tab === 'notices'}
          onClick={() => {
            open({ tab: 'notices' });
            void inbox.load();
          }}
        >
          {msg('通知中心', 'Notifications')}
          {inbox.data.unread > 0 && <strong>{inbox.data.unread}</strong>}
        </button>
      </nav>
      {tab === 'members' && children}
      {tab === 'notices' && (
        <TeamInbox
          team={team}
          inbox={inbox}
          open={note => open({ tab: 'episodes', target: note })}
        />
      )}
      {(tab === 'episodes' || tab === 'series') &&
        status !== 'ready' &&
        (status === 'loading' ? (
          <span role="status">{msg('正在读取剧集…', 'Loading series…')}</span>
        ) : (
          <div className="fo-cut fo-series">
            <div className="fo-cut-row">
              <span role="alert">
                {msg(
                  '无法读取剧集或成员，请检查网络和团队权限。',
                  'Could not load the series or members. Check your connection and team access.',
                )}
              </span>
              <button type="button" onClick={retry}>
                {msg('重试', 'Retry')}
              </button>
            </div>
          </div>
        ))}
      {/* A tab switch or transient read error must not unmount the owner's private drafts. */}
      {editor && team.owner && (
        <div hidden={tab !== 'series' || status !== 'ready'}>
          <SeriesAccess {...editor} onChange={change} onReload={retry} onSaving={setSaving} />
        </div>
      )}
      {tab === 'episodes' && status === 'ready' && (
        <TeamEpisodes
          key={target?.id}
          team={team}
          target={target}
          series={cuts}
          reviews={reviews}
          onReviewSaving={setSaving}
        />
      )}
    </>
  );
}
