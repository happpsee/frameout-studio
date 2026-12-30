import { type FormEvent, useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import { accountSnapshot } from '../../shell/settings/account';
import {
  cancelInvite,
  inviteToTeam,
  refreshMembers,
  type TeamDetail,
  type TeamInvite,
} from './teams';

export type Props = { team: TeamDetail; onChange: (team: TeamDetail) => void };
const normalize = (email: string) => email.trim().toLowerCase();
const find = (team: TeamDetail, email: string) =>
  team.invites.find(item => normalize(item.email) === email);
export const hasLink = (team: TeamDetail, invite: TeamInvite) =>
  invite.expiresAt === undefined ? Boolean(team.mailInvites) : invite.expiresAt !== null;
// Impossible times indicate clock skew. The server still enforces the one-minute cooldown.
export function secondsLeft(invite: TeamInvite) {
  if (!invite.resendAt) return 0;
  const seconds = Math.ceil((Date.parse(invite.resendAt) - Date.now()) / 1000);
  return seconds > 0 && seconds <= 60 ? seconds : 0;
}
export const full = ({ memberLimit, members, reserved }: TeamDetail) =>
  memberLimit != null && reserved != null && members.length + reserved >= memberLimit;
export function blocked(team: TeamDetail, invite?: TeamInvite) {
  if (invite?.domainBlocked) return true;
  if (team.memberLimit != null && team.members.length >= team.memberLimit) return true;
  if ((!invite || invite.expired) && full(team)) return true;
  if (!invite) return false;
  // Existing local reservations can be reused after signup if the team has room again.
  return team.mailInvites ? secondsLeft(invite) > 0 : hasLink(team, invite);
}

function failure(error: unknown) {
  const { code } = (error ?? {}) as { code?: string };
  switch (code) {
    case 'INVITE_DOMAIN_BLOCKED':
      return msg(
        '此邮箱域名不在团队邀请范围内，请联系管理员。',
        'This email domain is not allowed for team invitations. Contact your administrator.',
      );
    case 'INVITE_CHANGED':
      return msg('邀请已变更，请核对后再试。', 'The invitation changed. Review it and try again.');
    case 'INVITE_MAIL_FAILED':
      return msg(
        '邀请邮件发送失败。请检查邮件配置，稍后重发或取消邀请。',
        'Could not send the invitation email. Check the mail settings, then resend or cancel.',
      );
    case 'INVITE_RECENT':
      return msg(
        '请在上次发送一分钟后重发。',
        'Wait one minute after the last invitation before resending.',
      );
    case 'TEAM_FULL':
      return msg(
        '团队名额不足，请先腾出名额。',
        'Free up a team seat before inviting anyone else.',
      );
    case 'AWAITING_CONFIRMATION':
      return msg(
        '请先确认或取消已有的邮件邀请。',
        'Accept or cancel the existing email invitation first.',
      );
    case 'ALREADY_MEMBER':
      return msg('这个人已经在团队里了。', 'This person is already a member.');
    default:
      return error instanceof Error
        ? error.message
        : msg(
            '邀请操作失败，请刷新后重试。',
            'Could not update invitations. Refresh and try again.',
          );
  }
}

export function useInvitations({ team, onChange }: Props) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<TeamInvite>();
  const { sessionId } = accountSnapshot();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => void (active.current = false);
  }, []);
  const current = () => active.current && sessionId === accountSnapshot().sessionId;

  // Expiry releases seats. Re-read the reserved count instead of guessing from local time.
  useEffect(() => {
    const next = Math.min(
      ...team.invites
        .filter(i => !i.expired && i.expiresAt)
        .map(i => Date.parse(i.expiresAt!))
        .filter(at => at > Date.now()),
    );
    // Never pass an unbounded delay to setTimeout (it would fire immediately on overflow).
    const delay = next - Date.now();
    if (!Number.isFinite(delay) || delay > 7 * 86_400_000) return;
    const timer = window.setTimeout(() => {
      if (accountSnapshot().sessionId !== sessionId) return;
      void refreshMembers(team.id).then(
        updated => sessionId === accountSnapshot().sessionId && onChange(updated),
        () =>
          setError(
            msg('邀请列表未更新，请刷新。', 'Could not update invitations. Please refresh.'),
          ),
      );
    }, delay + 100);
    return () => window.clearTimeout(timer);
  }, [onChange, sessionId, team]);

  const run = async (action: () => Promise<TeamDetail>, write = false) => {
    if (busy || !current()) return;
    setBusy(true);
    setAsking(undefined);
    setError('');
    try {
      const next = await action();
      if (sessionId === accountSnapshot().sessionId) onChange(next);
    } catch (reason) {
      if (!current()) return;
      const message = failure(reason);
      setError(message);
      // Sending commits the invitation before SMTP delivery. Reconcile even on a lost reply.
      if (write) {
        try {
          const updated = await refreshMembers(team.id);
          if (sessionId === accountSnapshot().sessionId) onChange(updated);
        } catch {
          setError(
            message + ' ' + msg('列表未更新，请刷新。', 'The list is out of date. Please refresh.'),
          );
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const update = (request: { cancel: TeamInvite } | { address: string; expected?: TeamInvite }) =>
    run(async () => {
      const cancel = 'cancel' in request;
      const address = cancel ? normalize(request.cancel.email) : request.address;
      const expected = cancel ? request.cancel : request.expected;
      // Another tab may already have created, renewed or cancelled this invitation.
      const latest = await refreshMembers(team.id);
      if (!current() || !latest.owner) return latest;
      const invite = find(latest, address);
      if (
        (expected &&
          (expected.id !== invite?.id ||
            expected.expiresAt !== invite.expiresAt ||
            expected.revision !== invite.revision)) ||
        (!cancel &&
          (latest.mailInvites !== team.mailInvites || latest.inviteDays !== team.inviteDays))
      ) {
        setError(
          msg('邀请已变更，请核对后再试。', 'The invitation changed. Review it and try again.'),
        );
        return latest;
      }
      if (!cancel) {
        if (blocked(latest, invite)) return latest;
        if (invite && latest.mailInvites && !expected) {
          setAsking(invite);
          return latest;
        }
      }
      const next = cancel
        ? await cancelInvite(team.id, request.cancel)
        : await inviteToTeam(team.id, address, invite ? invite.revision : 'new');
      if (current()) setEmail(value => (normalize(value) === address ? '' : value));
      return next;
    }, true);

  const address = normalize(email);
  const existing = find(team, address);
  const ready = !busy && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) && !blocked(team, existing);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    if (existing && team.mailInvites) setAsking(existing);
    else void update({ address, expected: existing });
  };
  return {
    email,
    setEmail,
    submit,
    ready,
    busy,
    error,
    asking,
    setAsking,
    refresh: () => run(() => refreshMembers(team.id)),
    cancel: (invite: TeamInvite) => update({ cancel: invite }),
    resend: (invite: TeamInvite) => update({ address: normalize(invite.email), expected: invite }),
  };
}
