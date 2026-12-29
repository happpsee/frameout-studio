// 团队: make a team, invite people by email, see who is in it and who may publish to its asset
// library. A team shares published assets and delivered shots. each member's projects and canvases stay their own.
import { type FormEvent, useEffect, useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import TeamEpisodes from './TeamEpisodes';
import Icon from '../../ui/Icon';
import { SignIn } from '../../shell/settings/AccountSection';
import { accountSnapshot, subscribeAccount } from '../../shell/settings/account';
import {
  allowPublishing,
  cancelInvite,
  createTeam,
  inviteToTeam,
  removeFromTeam,
  subscribeTeams,
  teamDetail,
  teamsSnapshot,
  type TeamDetail,
} from './teams';
import '../world/worlds.css';
import './teams.css';

const failed = (error: unknown) =>
  error instanceof Error ? error.message : msg('没有成功，请再试一次', 'That did not work');

function NewTeam({ onCreated }: { onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    createTeam(name.trim()).then(
      team => (setName(''), onCreated(team.id)),
      e => setError(failed(e)),
    );
  };
  return (
    <form className="fo-world-new" onSubmit={submit}>
      <input
        value={name}
        maxLength={40}
        aria-label={msg('新团队的名字', 'Name of the new team')}
        placeholder={msg('新团队，比如：雨夜组', 'New team')}
        onChange={event => setName(event.target.value)}
      />
      <button type="submit" disabled={!name.trim()}>
        <Icon name="plus" />
        <span className="fo-sr-only">{msg('新建团队', 'Create team')}</span>
      </button>
      {error && <small role="alert">{error}</small>}
    </form>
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
                onChange={event =>
                  run(allowPublishing(team.id, member.userId, event.target.checked))
                }
              />
              {msg('能发布', 'Can publish')}
            </label>
            {team.owner && !member.owner ? (
              <button
                type="button"
                aria-label={msg(`移除 ${member.email}`, `Remove ${member.email}`)}
                onClick={() =>
                  run(removeFromTeam(team.id, member.userId, false).then(() => teamDetail(team.id)))
                }
              >
                {msg('移除', 'Remove')}
              </button>
            ) : (
              <span />
            )}
          </li>
        ))}
        {team.invites.map(invite => (
          <li key={`invite-${invite.id}`} className="is-pending">
            <span>{invite.email}</span>
            <span className="fo-team-role">
              {team.mailInvites
                ? msg('等待确认', 'Pending confirmation')
                : msg('等对方注册', 'Not signed up yet')}
            </span>
            <span />
            {team.owner ? (
              <button
                type="button"
                aria-label={msg(`取消邀请 ${invite.email}`, `Cancel invite for ${invite.email}`)}
                onClick={() => run(cancelInvite(team.id, invite.id))}
              >
                {msg('取消', 'Cancel')}
              </button>
            ) : (
              <span />
            )}
          </li>
        ))}
      </ul>
      {team.owner && <Invite team={team} onInvited={next => run(Promise.resolve(next))} />}
      {error && <small role="alert">{error}</small>}
    </>
  );
}

function Invite({ team, onInvited }: { team: TeamDetail; onInvited: (team: TeamDetail) => void }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const ready = !sending && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSending(true);
    inviteToTeam(team.id, email.trim())
      .then(
        next => (setEmail(''), setError(''), onInvited(next)),
        e => setError(failed(e)),
      )
      .finally(() => setSending(false));
  };
  return (
    <form className="fo-team-invite" onSubmit={submit}>
      <input
        type="email"
        value={email}
        aria-label={msg('邀请成员的邮箱', 'Email to invite')}
        placeholder={msg('输入邮箱邀请成员', 'Invite by email')}
        onChange={event => setEmail(event.target.value)}
      />
      <button type="submit" className="fo-primary-button" disabled={!ready}>
        {sending ? msg('处理中…', 'Working…') : msg('邀请', 'Invite')}
      </button>
      <small>
        {team.mailInvites
          ? msg(
              '邀请链接将发到这个邮箱，7 天内有效。再次邀请会使原链接失效。',
              'An invitation will be sent to this email. Links expire in 7 days or when replaced.',
            )
          : msg(
              '已注册帧外账号的邮箱直接加入；还没注册的，用这个邮箱注册后自动加入。',
              'A registered email joins at once; anyone else joins when they sign up with it.',
            )}
      </small>
      {error && <small role="alert">{error}</small>}
    </form>
  );
}

function Leave({ team, onLeft }: { team: TeamDetail; onLeft: () => void }) {
  const [asking, setAsking] = useState(false);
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
              removeFromTeam(team.id, me.userId, true).then(onLeft, e => setError(failed(e)))
            }
          >
            {msg('确定退出', 'Leave')}
          </button>
          <button type="button" onClick={() => setAsking(false)}>
            {msg('取消', 'Cancel')}
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setAsking(true)}>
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

export default function TeamsPage() {
  const { signedIn } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  const teams = useSyncExternalStore(subscribeTeams, teamsSnapshot);
  const [episodes, setEpisodes] = useState(false);
  const [teamId, setTeamId] = useState<string>();
  const [team, setTeam] = useState<TeamDetail>();
  const [error, setError] = useState('');
  const chosen = teams.find(item => item.id === teamId) ?? teams[0];
  useEffect(() => {
    if (!chosen) return setTeam(undefined);
    let current = true;
    teamDetail(chosen.id).then(
      next => current && (setTeam(next), setError('')),
      e => current && setError(failed(e)),
    );
    return () => void (current = false);
  }, [chosen]);
  if (!signedIn) return <SignedOut />;
  return (
    <main className="fo-worlds">
      <aside className="fo-worlds-list" aria-label={msg('团队', 'Teams')}>
        {teams.map(item => (
          <button
            key={item.id}
            type="button"
            aria-pressed={item.id === chosen?.id}
            onClick={() => setTeamId(item.id)}
          >
            <strong>{item.name}</strong>
            <span>{item.owner ? msg('你创建的', 'Yours') : msg('成员', 'Member')}</span>
          </button>
        ))}
        <NewTeam onCreated={setTeamId} />
      </aside>
      {!chosen ? (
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
          {error && <small role="alert">{error}</small>}
          {team?.id === chosen.id && (
            <>
              <nav
                className="fo-cut-row fo-cut-tabs"
                aria-label={msg('团队工作区', 'Team workspace')}
              >
                <button type="button" aria-pressed={!episodes} onClick={() => setEpisodes(false)}>
                  {msg('成员管理', 'Members')}
                </button>
                <button type="button" aria-pressed={episodes} onClick={() => setEpisodes(true)}>
                  {msg('分集成片', 'Episode cuts')}
                </button>
              </nav>
              {episodes ? (
                <TeamEpisodes key={team.id} team={team} />
              ) : (
                <>
                  <Members team={team} onChange={setTeam} />
                  <Leave team={team} onLeft={() => setTeamId(undefined)} />
                </>
              )}
            </>
          )}
        </section>
      )}
    </main>
  );
}
