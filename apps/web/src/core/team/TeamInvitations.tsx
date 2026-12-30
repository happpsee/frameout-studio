import { useEffect, useState } from 'react';
import { getLocale, msg } from '../../i18n';
import type { TeamDetail, TeamInvite } from './teams';
import { type Props, blocked, full, hasLink, secondsLeft, useInvitations } from './useInvitations';
import './TeamInvitations.css';

function promptText(team: TeamDetail) {
  if (!team.mailInvites)
    return msg(
      '已注册的邮箱直接加入。其他人用受邀邮箱注册后自动加入。',
      'Registered users join immediately. Others join when they sign up with the invited email.',
    );
  const days = team.inviteDays ?? 7;
  return msg(
    `邀请链接 ${days} 天内有效。收件人需用受邀邮箱登录并确认加入。`,
    `Links are valid for ${days} ${days === 1 ? 'day' : 'days'}. Recipients must sign in with the invited email and accept.`,
  );
}

function InviteStatus({ team, invite }: { team: TeamDetail; invite: TeamInvite }) {
  const mailed = hasLink(team, invite);
  const state = invite.domainBlocked
    ? msg('域名受限 · 不占名额', 'Domain blocked · No seat reserved')
    : !mailed
      ? msg('等待注册', 'Awaiting signup')
      : invite.expired
        ? msg('已过期', 'Expired')
        : msg('等待确认', 'Awaiting acceptance');
  const date =
    invite.expiresAt &&
    new Date(invite.expiresAt).toLocaleString(getLocale(), {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  return (
    <div className="fo-invitation-address">
      <span>{invite.email}</span>
      <small>
        <span className={invite.expired || invite.domainBlocked ? 'is-expired' : undefined}>
          {state}
        </span>
        {date && (
          <time dateTime={invite.expiresAt ?? undefined}>
            {invite.expired
              ? invite.domainBlocked
                ? msg(date + ' 已过期', 'Expired ' + date)
                : date
              : msg(date + ' 到期', 'Expires ' + date)}
          </time>
        )}
      </small>
    </div>
  );
}

type Controls = ReturnType<typeof useInvitations>;
function Pending({
  team,
  invite,
  controls,
}: {
  team: TeamDetail;
  invite: TeamInvite;
  controls: Controls;
}) {
  const { asking, setAsking, busy, resend, cancel } = controls;
  const cooldown = secondsLeft(invite);
  const local = !hasLink(team, invite);
  const disabled = busy || blocked(team, invite);
  const confirming = asking?.id === invite.id && team.mailInvites && !invite.domainBlocked;
  return (
    <li>
      <InviteStatus team={team} invite={invite} />
      {confirming && asking ? (
        <div className="fo-invitation-confirm">
          <span>
            {local
              ? msg(
                  '改发邮件后，对方需要确认才能加入。',
                  'Sending email will require the recipient to accept before joining.',
                )
              : msg('重发会让旧链接立即失效。', 'Resending immediately invalidates the old link.')}
          </span>
          <button type="button" autoFocus onClick={() => setAsking(undefined)}>
            {msg('返回', 'Back')}
          </button>
          <button
            type="button"
            disabled={disabled}
            className="fo-primary-button"
            onClick={() => void resend(asking)}
          >
            {local ? msg('确认发送', 'Confirm send') : msg('确认重发', 'Confirm resend')}
          </button>
        </div>
      ) : (
        <div className="fo-invitation-actions">
          {team.mailInvites && !invite.domainBlocked && (
            <button
              type="button"
              disabled={disabled}
              aria-label={
                local
                  ? msg('发送邀请邮件 ' + invite.email, 'Email invitation to ' + invite.email)
                  : msg('重发邀请 ' + invite.email, 'Resend invitation to ' + invite.email)
              }
              onClick={() => setAsking(invite)}
            >
              {cooldown > 0
                ? msg(cooldown + ' 秒后重发', 'Resend in ' + cooldown + 's')
                : local
                  ? msg('发送邮件', 'Send email')
                  : msg('重发', 'Resend')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            aria-label={msg('取消邀请 ' + invite.email, 'Cancel invite for ' + invite.email)}
            onClick={() => void cancel(invite)}
          >
            {msg('取消邀请', 'Cancel invite')}
          </button>
        </div>
      )}
    </li>
  );
}

export default function TeamInvitations({ team, onChange }: Props) {
  const controls = useInvitations({ team, onChange });
  const { members, memberLimit, reserved, invites } = team;
  const { email, setEmail, busy, error, refresh, ready, submit } = controls;
  const [, tick] = useState(0);
  const allowed = invites.filter(invite => !invite.domainBlocked);
  const waiting = team.mailInvites && allowed.some(invite => secondsLeft(invite) > 0);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => tick(n => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [waiting]);
  return (
    <section className="fo-invitations" aria-label={msg('邀请成员', 'Invite members')}>
      <header>
        <h2>{msg('邀请成员', 'Invite members')}</h2>
        {memberLimit != null && reserved != null && (
          <span>
            <strong>
              {msg('已用 ', 'Used ')}
              {members.length + reserved} / {memberLimit}
            </strong>
            {msg(
              `成员 ${members.length} · 预留 ${reserved}`,
              `Members ${members.length} · Reserved ${reserved}`,
            )}
          </span>
        )}
        <button type="button" disabled={busy} onClick={() => void refresh()}>
          {msg('刷新邀请', 'Refresh invites')}
        </button>
      </header>
      {full(team) && (
        <p className="fo-invitations-full">
          {memberLimit != null && members.length >= memberLimit
            ? msg(
                '团队成员已满。请移除成员或联系管理员提高上限。',
                'The team is full. Remove a member or ask your administrator to raise the limit.',
              )
            : msg(
                '名额已满。取消有效邀请或移除成员可腾出名额。',
                'All seats are taken. Cancel an active invitation or remove a member to free a seat.',
              )}
        </p>
      )}
      <form onSubmit={submit}>
        <input
          type="email"
          maxLength={254}
          value={email}
          disabled={busy}
          placeholder={msg('输入邮箱邀请成员', 'Invite by email')}
          aria-label={msg('邀请成员的邮箱', 'Email to invite')}
          onChange={event => setEmail(event.target.value)}
        />
        <button type="submit" className="fo-primary-button" disabled={!ready}>
          {msg('邀请', 'Invite')}
        </button>
      </form>
      <p>{promptText(team)}</p>
      {!team.mailInvites && allowed.some(invite => !hasLink(team, invite)) && (
        <p>
          {msg(
            '对方已注册但没能加入时，腾出名额后可重新输入同一邮箱邀请。',
            'If someone signed up while the team was full, free a seat and invite the same email again.',
          )}
        </p>
      )}
      {!team.mailInvites && allowed.some(invite => hasLink(team, invite)) && (
        <p>
          {msg(
            '邮件邀请已停用。已发链接仍需对方确认，你只能取消邀请。',
            'Email invitations are off. Existing links still require acceptance. You can only cancel them.',
          )}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {invites.length > 0 && (
        <ul aria-label={msg('待处理的邀请', 'Pending invitations')}>
          {invites.map(invite => (
            <Pending key={invite.id} team={team} invite={invite} controls={controls} />
          ))}
        </ul>
      )}
    </section>
  );
}
