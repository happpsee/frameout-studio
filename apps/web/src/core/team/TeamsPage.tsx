// 团队: make a team, invite people by email, see who is in it and who may publish to its asset
// library. A team shares published assets and delivered shots. each member's projects and canvases stay their own.
import { type FormEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import { randomId } from '../project/random-id';
import TeamWorkspace from './TeamWorkspace';
import TeamReadStatus from './TeamReadStatus';
import TeamInvitations from './TeamInvitations';
import Icon from '../../ui/Icon';
import { SignIn } from '../../shell/settings/AccountSection';
import { accountSnapshot, subscribeAccount } from '../../shell/settings/account';
import {
  allowPublishing,
  createTeam,
  loadTeams,
  membershipChanged,
  refreshMembers,
  removeFromTeam,
  subscribeTeams,
  teamDetail,
  teamListSnapshot,
  type TeamDetail,
  type TeamMember,
} from './teams';
import '../world/worlds.css';
import './teams.css';
import TeamWallet from './TeamWallet';

const failed = (error: unknown) =>
  membershipChanged(error)
    ? msg(
        '成员已变更，操作未生效。请刷新后重新核对。',
        'Membership changed. Refresh and review the member before trying again.',
      )
    : error instanceof Error
      ? error.message
      : msg('没有成功，请再试一次', 'That did not work');

function NewTeam({ onCreated }: { onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // The form is scoped to this sign-in. Only an explicit retry of the same draft
  // can reuse an unconfirmed request. Identically named teams are otherwise valid.
  const attempt = useRef<{ id: string; name: string; pending: boolean } | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const title = name.trim();
    if (!title || attempt.current?.pending) return;
    const { sessionId } = accountSnapshot();
    const id = attempt.current?.name === title ? attempt.current.id : randomId();
    attempt.current = { id, name: title, pending: true };
    setBusy(true);
    setError('');
    try {
      const team = await createTeam(title, id);
      attempt.current = null;
      setName(current => (current.trim() === title ? '' : current));
      onCreated(team.id);
    } catch (reason) {
      if (sessionId !== accountSnapshot().sessionId) return;
      const { status, code } = (reason ?? {}) as { status?: number; code?: string };
      if (!status || status === 408 || status >= 500) {
        // The POST may already have committed. A refresh must never repeat it.
        void loadTeams();
        setError(
          msg(
            '未能确认团队是否已创建，请先核对团队列表，必要时用原名称重试。',
            'Creation could not be confirmed. Check your teams before retrying with the same name.',
          ),
        );
      } else {
        attempt.current = null;
        setError(
          code === 'TEAM_CREATION_LIMIT'
            ? msg(
                failed(reason),
                'Team creation limit reached. You can still use existing teams or accept an invitation.',
              )
            : failed(reason),
        );
      }
    } finally {
      if (attempt.current) attempt.current.pending = false;
      setBusy(false);
    }
  };
  return (
    <>
      <form className="fo-world-new" onSubmit={event => void submit(event)}>
        <input
          value={name}
          maxLength={40}
          aria-label={msg('新团队的名字', 'Name of the new team')}
          placeholder={msg('新团队，比如：雨夜组', 'New team')}
          onChange={event => setName(event.target.value)}
        />
        <button type="submit" disabled={busy || !name.trim()}>
          <Icon name="plus" />
          <span className="fo-sr-only">{msg('新建团队', 'Create team')}</span>
        </button>
      </form>
      {error && <small role="alert">{error}</small>}
    </>
  );
}

function Members({ team, onChange }: { team: TeamDetail; onChange: (team: TeamDetail) => void }) {
  const me = accountSnapshot().view?.email;
  const [error, setError] = useState('');
  const run = (change: Promise<TeamDetail>) =>
    change.then(
      next => (setError(''), onChange(next)),
      e => setError(failed(e)),
    );
  return (
    <>
      <ul className="fo-team-members" aria-label={msg('成员', 'Members')}>
        {team.members.map(member => (
          <li key={member.userId}>
            <span>
              {member.email}
              {member.email === me && <em>{msg('（你）', ' (you)')}</em>}
            </span>
            <span className="fo-team-role">
              {member.owner ? msg('创建者', 'Owner') : msg('成员', 'Member')}
            </span>
            <label>
              <input
                type="checkbox"
                checked={member.canPublish}
                disabled={!team.owner || member.owner}
                onChange={event => run(allowPublishing(team.id, member, event.target.checked))}
              />
              {msg('能发布', 'Can publish')}
            </label>
            {team.owner && !member.owner ? (
              <button
                type="button"
                aria-label={msg(`移除 ${member.email}`, `Remove ${member.email}`)}
                onClick={() => run(removeFromTeam(team.id, member, false))}
              >
                {msg('移除', 'Remove')}
              </button>
            ) : (
              <span />
            )}
          </li>
        ))}
      </ul>
      {error && <small role="alert">{error}</small>}
      {team.owner && (
        <TeamInvitations
          team={team}
          onChange={next => {
            setError('');
            onChange(next);
          }}
        />
      )}
      <TeamWallet key={team.id} team={team} />
    </>
  );
}

function Leave({ team, onLeft }: { team: TeamDetail; onLeft: () => void }) {
  const [asking, setAsking] = useState<TeamMember>();
  const [error, setError] = useState('');
  const me = team.members.find(member => member.email === accountSnapshot().view?.email);
  if (team.owner || !me) return null;
  return (
    <div className="fo-team-leave">
      {asking ? (
        <>
          <span>
            {msg(
              '退出后不能再用这个团队的资产库；你的项目还在，引入过的资产也还在。',
              'You keep your projects and the assets you brought in.',
            )}
          </span>
          <button
            type="button"
            onClick={() =>
              removeFromTeam(team.id, asking, true).then(onLeft, e => setError(failed(e)))
            }
          >
            {msg('确定退出', 'Leave')}
          </button>
          <button type="button" onClick={() => setAsking(undefined)}>
            {msg('取消', 'Cancel')}
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setAsking(me)}>
          {msg('退出团队', 'Leave team')}
        </button>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

function SignedOut() {
  return (
    <main className="fo-worlds">
      <section className="fo-worlds-empty fo-teams-signed-out">
        <h1>{msg('和团队共用人物、道具和场景', 'Share characters and places with a team')}</h1>
        <p>
          {msg(
            '团队成员共用一个资产库；每个人的项目和画布只属于自己，别人看不到也改不了。登录帧外账号后才能建团队或加入团队，个人项目不受影响。',
            'A team shares one asset library; each member’s projects and canvases stay their own. Sign in to a FRAMEOUT account to make or join a team. Personal projects work as before.',
          )}
        </p>
        <div className="fo-account">
          <SignIn />
        </div>
      </section>
    </main>
  );
}

// Each visit owns its own member actions, drafts, wallet and detail request. A response
// from a previous visit cannot update a newly opened team, even on a quick A → B → A.
function TeamPanel({ id, onLeft }: { id: string; onLeft: () => void }) {
  const [team, setTeam] = useState<TeamDetail | null>();
  const [attempt, setAttempt] = useState(0);
  const [members, setMembers] = useState<'loading' | 'error' | 'ready'>('ready');
  const latest = useRef(0);
  // A temporary failure belongs to the members tab. Keep the workspace and its drafts.
  const reopen = () => {
    const request = ++latest.current;
    setMembers('loading');
    void refreshMembers(id).then(
      next => {
        if (request !== latest.current) return;
        setTeam(next);
        setMembers('ready');
      },
      error => {
        if (request !== latest.current) return;
        if ([401, 403, 404].includes(error?.status)) {
          setMembers('ready');
          setTeam(null);
        } else setMembers('error');
      },
    );
  };
  useEffect(() => {
    let current = true;
    teamDetail(id).then(
      next => current && setTeam(next),
      () => current && setTeam(null),
    );
    return () => void (current = false);
  }, [id, attempt]);
  if (!team)
    return (
      <TeamReadStatus
        loading={team === undefined}
        retryDetail={() => {
          setTeam(undefined);
          setAttempt(value => value + 1);
        }}
      />
    );
  const email = accountSnapshot().view?.email;
  const membershipId = team.members.find(member => member.email === email)?.membershipId;
  return (
    <TeamWorkspace key={membershipId} team={team} onReopenMembers={reopen}>
      {members === 'ready' ? (
        <>
          <Members team={team} onChange={setTeam} />
          <Leave team={team} onLeft={onLeft} />
        </>
      ) : (
        <TeamReadStatus loading={members === 'loading'} retryDetail={reopen} />
      )}
    </TeamWorkspace>
  );
}

export default function TeamsPage() {
  const { signedIn, sessionId } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  return signedIn ? <SignedInTeams key={sessionId} /> : <SignedOut />;
}

function SignedInTeams() {
  const { teams, status } = useSyncExternalStore(subscribeTeams, teamListSnapshot);
  const [selection, select] = useState<{ id?: string }>({});
  const chosen = teams.find(item => item.id === selection.id) ?? teams[0];
  // A late create or leave must not undo a more recent choice in the sidebar.
  const chooseIfCurrent = (id?: string) =>
    select(current => (current === selection ? { id } : current));
  return (
    <main className="fo-worlds">
      <aside className="fo-worlds-list" aria-label={msg('团队', 'Teams')}>
        {teams.map(item => (
          <button
            key={item.id}
            type="button"
            aria-pressed={item.id === chosen?.id}
            onClick={() => select({ id: item.id })}
          >
            <strong>{item.name}</strong>
            <span>{item.owner ? msg('你创建的', 'Yours') : msg('成员', 'Member')}</span>
          </button>
        ))}
        <NewTeam onCreated={chooseIfCurrent} />
      </aside>
      {status !== 'ready' ? (
        <section className="fo-worlds-main">
          <TeamReadStatus loading={status === 'loading'} />
        </section>
      ) : !chosen ? (
        <section className="fo-worlds-empty">
          <h1>{msg('建一个团队，和大家共用资产', 'Make a team to share assets')}</h1>
          <p>
            {msg(
              '团队成员共用一个资产库：人物、道具、场景发布一次，大家都能引入自己的项目。每个人的项目和画布只属于自己，别人看不到也改不了。',
              'Members share one asset library: publish a character once and everyone can bring it into their projects. Each member’s projects and canvases stay their own.',
            )}
          </p>
        </section>
      ) : (
        <section className="fo-worlds-main fo-team">
          <h1>{chosen.name}</h1>
          <p className="is-faint">
            {msg(
              '团队共享资产库和主动交付的镜头。个人项目和画布保持私有。“能发布”的成员可发布资产新版本。',
              'Teams share published assets and delivered shots. Projects and canvases stay private. Publishers can add asset versions.',
            )}
          </p>
          <TeamPanel key={chosen.id} id={chosen.id} onLeft={() => chooseIfCurrent()} />
        </section>
      )}
    </main>
  );
}
