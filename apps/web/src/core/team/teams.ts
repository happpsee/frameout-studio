// The teams the signed-in 帧外账号 belongs to. A team shares assets; each member's projects and
// canvases stay their own. Memberships and pending requests belong to one sign-in only.
import { queue } from '@frameout/shared';
import { msg } from '../../i18n';
import { accountCall, accountSnapshot, subscribeAccount } from '../../shell/settings/account';

export interface Team {
  id: string;
  name: string;
}
/** A team as its member sees it: the creator manages it; publishing is granted per member. */
export interface MyTeam extends Team {
  owner: boolean;
  canPublish: boolean;
}
export interface TeamMember {
  membershipId?: string;
  userId: number;
  email: string;
  owner: boolean;
  canPublish: boolean;
}
export interface TeamInvite {
  revision?: string;
  id: number;
  email: string;
  // Absent on older servers. An explicit null means local registration, without a link.
  expiresAt?: string | null;
  resendAt?: string | null;
  expired?: boolean;
  domainBlocked?: boolean;
}
export interface TeamDetail extends MyTeam {
  members: TeamMember[];
  mailInvites?: boolean;
  invites: TeamInvite[];
  inviteDays?: number;
  memberLimit?: number;
  reserved?: number | null;
}

type RawTeam = { id: string; name: string; role: string; can_publish: boolean };
type RawDetail = RawTeam & {
  mail_invites?: boolean;
  invite_days?: number;
  member_limit?: number;
  reserved?: number | null;
  members: {
    membership_id?: string;
    user_id: number;
    email: string;
    role: string;
    can_publish: boolean;
  }[];
  invites: {
    id: number;
    email: string;
    revision?: string;
    expires_at?: string | null;
    resend_at?: string | null;
    expired?: boolean;
    domain_blocked?: boolean;
  }[];
};
/** Absent on servers which predate per-membership checks. */
export const validMembership = (id: unknown) =>
  id === undefined || (typeof id === 'string' && /^[a-f0-9]{32}$/.test(id));
export const membershipChanged = (error: unknown) =>
  (error as { code?: string } | null)?.code === 'MEMBERSHIP_CHANGED';

function myTeam(raw: RawTeam): MyTeam {
  const team = cleanTeam(raw);
  if (!team || typeof raw.name !== 'string') throw new Error('Invalid team');
  return { ...team, owner: raw.role === 'owner', canPublish: Boolean(raw.can_publish) };
}
function detail(raw: RawDetail, expected?: string): TeamDetail {
  if (
    !raw ||
    (expected && raw.id !== expected) ||
    !Array.isArray(raw.members) ||
    !Array.isArray(raw.invites) ||
    raw.members.some(
      member => typeof member?.email !== 'string' || !validMembership(member.membership_id),
    ) ||
    (raw.role === 'owner' &&
      raw.invites.some(
        invite =>
          typeof invite?.email !== 'string' ||
          !Number.isSafeInteger(invite.id) ||
          (invite.revision !== undefined && !/^[a-f0-9]{32}$/.test(invite.revision)),
      ))
  )
    throw new Error(msg('团队详情格式有误', 'Invalid team details'));
  return {
    ...myTeam(raw),
    members: raw.members.map(member => ({
      userId: member.user_id,
      membershipId: member.membership_id,
      email: member.email,
      owner: member.role === 'owner',
      canPublish: member.can_publish,
    })),
    invites:
      raw.role === 'owner'
        ? raw.invites.map(invite => ({
            id: invite.id,
            email: invite.email,
            revision: invite.revision,
            expiresAt: invite.expires_at,
            resendAt: invite.resend_at,
            expired: invite.expired,
            domainBlocked: invite.domain_blocked === true,
          }))
        : [],
    mailInvites: raw.mail_invites === true,
    inviteDays: raw.invite_days,
    memberLimit: raw.member_limit,
    reserved: raw.reserved,
  };
}

interface TeamList {
  teams: MyTeam[];
  status: 'loading' | 'ready' | 'error';
}
const signedOut: TeamList = { teams: [], status: 'ready' };
const loading: TeamList = { teams: [], status: 'loading' };
let state: TeamList = signedOut;
let loadedFor: number | undefined;
let latest = 0;
const listeners = new Set<() => void>();
function publish(next: TeamList) {
  state = next;
  listeners.forEach(listener => listener());
}

export const cleanTeam = (raw: unknown): Team | undefined => {
  const team = raw as Partial<Team> | null;
  return team && typeof team.id === 'string' && /^[\w-]{1,64}$/.test(team.id)
    ? { id: team.id, name: typeof team.name === 'string' ? team.name.slice(0, 40) : '' }
    : undefined;
};

/** Recheck ownership on read, including the first render after time without subscribers. */
export function teamListSnapshot() {
  const { signedIn, sessionId } = accountSnapshot();
  if (!signedIn) return signedOut;
  return loadedFor === sessionId ? state : loading;
}
export const teamsSnapshot = () => teamListSnapshot().teams;

export async function loadTeams() {
  const { signedIn, sessionId } = accountSnapshot();
  const request = ++latest;
  const keepList = loadedFor === sessionId && state.status === 'ready';
  loadedFor = sessionId;
  if (!signedIn) return publish(signedOut);
  if (!keepList) publish(loading);
  let result: TeamList;
  try {
    const reply = await accountCall<{ teams: RawTeam[] }>('/teams');
    if (!Array.isArray(reply?.teams)) throw new Error('Invalid team list');
    const teams = reply.teams.map(myTeam);
    if (new Set(teams.map(team => team.id)).size !== teams.length)
      throw new Error('Duplicate team');
    result = { teams, status: 'ready' };
  } catch {
    result = { teams: [], status: 'error' };
  }
  if (request === latest && accountSnapshot().sessionId === sessionId) publish(result);
}

export function subscribeTeams(listener: () => void) {
  listeners.add(listener);
  const check = () => {
    if (accountSnapshot().sessionId !== loadedFor) void loadTeams();
  };
  const stop = subscribeAccount(check);
  check();
  return () => {
    listeners.delete(listener);
    stop();
  };
}

// ---- Managing a team. Each call answers with the team as it is now.

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

function requireSession(sessionId: number) {
  if (sessionId !== accountSnapshot().sessionId)
    throw new Error(msg('登录账号已变更', 'The signed-in account changed'));
}

// Serialize changes to one team, including the read after a removal. Other teams and other
// sign-ins have independent queues. Recheck both before sending and before any follow-up.
const queueKey = (session: number, team: string) => `members:${session}:${team}`;
function change<T>(id: string, work: (session: number) => Promise<T>) {
  const { sessionId } = accountSnapshot();
  return queue(queueKey(sessionId, id), () => {
    requireSession(sessionId);
    return work(sessionId);
  });
}

export async function createTeam(name: string, requestId: string) {
  const { sessionId } = accountSnapshot();
  const made = detail(
    await accountCall<RawDetail>('/teams', send('POST', { name, request_id: requestId })),
  );
  requireSession(sessionId);
  await loadTeams();
  requireSession(sessionId);
  return made;
}

const readDetail = async (id: string) => detail(await accountCall<RawDetail>(`/teams/${id}`), id);

export async function teamDetail(id: string) {
  const { sessionId } = accountSnapshot();
  // Reopening waits for edits already made here, without queuing behind stale reads.
  await queue(queueKey(sessionId, id), () => {});
  requireSession(sessionId);
  return readDetail(id);
}

// An in-place refresh must not race a later member edit and restore an older snapshot.
export const refreshMembers = (id: string) => change(id, () => readDetail(id));

const edit = (id: string, path: string, init: RequestInit) =>
  change(id, async () => detail(await accountCall<RawDetail>(`/teams/${id}${path}`, init), id));

export const inviteToTeam = (id: string, email: string, expected?: string) =>
  edit(id, '/invites', send('POST', { email, expected }));
export const cancelInvite = (id: string, invite: TeamInvite) =>
  edit(
    id,
    `/invites/${invite.id}` + (invite.revision ? '/' + invite.revision : ''),
    send('DELETE'),
  );
export const allowPublishing = (id: string, member: TeamMember, allowed: boolean) =>
  edit(
    id,
    `/members/${member.userId}`,
    send('PATCH', { can_publish: allowed, membership_id: member.membershipId }),
  );

/** The creator removes someone, or a member leaves (member = themselves). */
export function removeFromTeam(id: string, member: TeamMember, leaving: false): Promise<TeamDetail>;
export function removeFromTeam(id: string, member: TeamMember, leaving: true): Promise<void>;
export function removeFromTeam(id: string, member: TeamMember, leaving: boolean) {
  return change(id, async session => {
    const suffix = member.membershipId ? '/' + member.membershipId : '';
    await accountCall(`/teams/${id}/members/${member.userId}` + suffix, send('DELETE'));
    requireSession(session);
    if (leaving) return loadTeams();
    return readDetail(id);
  });
}
