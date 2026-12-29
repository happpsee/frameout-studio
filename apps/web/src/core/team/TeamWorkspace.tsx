import { type ReactNode, useEffect, useState } from 'react';
import { accountCall } from '../../shell/settings/account';
import { msg } from '../../i18n';
import TeamInbox, { type Notice, useInbox } from './TeamInbox';
import TeamEpisodes from './TeamEpisodes';
import SeriesAccess, { type Series } from './SeriesAccess';
import type { TeamDetail } from './teams';
import './series.css';

export default function TeamWorkspace({
  team,
  onReopenMembers,
  children,
}: {
  team: TeamDetail;
  onReopenMembers: () => void;
  children: ReactNode;
}) {
  const [tab, setTab] = useState<'members' | 'episodes' | 'series' | 'notices'>('members');
  const [target, setTarget] = useState<Notice>();
  const [series, setSeries] = useState<Series[]>([]);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const inbox = useInbox(team.id);
  useEffect(() => {
    if (tab !== 'episodes' && tab !== 'series') return;
    let active = true;
    setReady(false);
    accountCall<Series[]>('/teams/' + team.id + '/series').then(
      items => {
        if (active) {
          setSeries(items);
          setError('');
          setReady(true);
        }
      },
      (e: Error) => {
        if (active) {
          setSeries([]);
          setError(e.message);
          setReady(true);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [tab, team.id]);
  return (
    <>
      <nav className="fo-cut-row fo-cut-tabs" aria-label={msg('团队工作区', 'Team workspace')}>
        <button
          type="button"
          aria-pressed={tab === 'members'}
          onClick={() => {
            if (tab !== 'members') onReopenMembers();
            setTab('members');
          }}
        >
          {msg('成员管理', 'Members')}
        </button>
        <button
          type="button"
          aria-pressed={tab === 'episodes'}
          onClick={() => {
            setTarget(undefined);
            setTab('episodes');
          }}
        >
          {msg('分集成片', 'Episode cuts')}
        </button>
        {team.owner && (
          <button type="button" aria-pressed={tab === 'series'} onClick={() => setTab('series')}>
            {msg('剧集权限', 'Series access')}
          </button>
        )}
        <button
          type="button"
          aria-pressed={tab === 'notices'}
          onClick={() => {
            setTab('notices');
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
          open={note => {
            setTarget(note);
            setTab('episodes');
          }}
        />
      )}
      {(tab === 'episodes' || tab === 'series') && error && <small role="alert">{error}</small>}
      {tab === 'series' && team.owner && ready && !error && (
        <SeriesAccess team={team} series={series} onChange={setSeries} />
      )}
      {tab === 'episodes' && ready && !error && (
        <TeamEpisodes key={target?.id} team={team} target={target} series={series} />
      )}
    </>
  );
}
