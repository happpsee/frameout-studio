// The teams the signed-in 帧外账号 belongs to. A team shares assets; each member's projects and
// canvases stay their own. Signed out, or before the service knows of teams, there are none, and
// every project is personal.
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
  userId: number;
  email: string;
  owner: boolean;
  canPublish: boolean;
}
export interface TeamDetail extends MyTeam {
  members: TeamMember[];
  mailInvites?: boolean;
  invites: { id: number; email: string }[];
}

type RawTeam = { id: string; name: string; role: string; can_publish: boolean };
type RawDetail = RawTeam & {
  mail_invites?: boolean;
  members: { user_id: number; email: string; role: string; can_publish: boolean }[];
  invites: { id: number; email: string }[];
};
const myTeam = (raw: RawTeam): MyTeam | undefined => {
  const team = cleanTeam(raw);
  return team && { ...team, owner: raw.role === 'owner', canPublish: Boolean(raw.can_publish) };
};
const detail = (raw: RawDetail): TeamDetail => ({
  ...myTeam(raw)!,
  members: raw.members.map(member => ({
    userId: member.user_id,
    email: member.email,
    owner: member.role === 'owner',
    canPublish: member.can_publish,
  })),
  invites: raw.invites,
  mailInvites: raw.mail_invites,
});

let teams: MyTeam[] = [];
let loadedFor: boolean | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());

export const cleanTeam = (raw: unknown): Team | undefined => {
  const team = raw as Partial<Team> | null;
  return team && typeof team.id === 'string' && /^[\w-]{1,64}$/.test(team.id)
    ? { id: team.id, name: typeof team.name === 'string' ? team.name.slice(0, 40) : '' }
    : undefined;
};

/** Asks the service again; signed out, the list is empty. */
export async function loadTeams() {
  const signedIn = accountSnapshot().signedIn;
  loadedFor = signedIn;
  const reply = signedIn
    ? await accountCall<{ teams?: RawTeam[] }>('/teams').catch(() => null)
    : null;
  teams = (reply?.teams ?? []).map(myTeam).filter((team): team is MyTeam => Boolean(team));
  changed();
}

export const teamsSnapshot = () => teams;
export function subscribeTeams(listener: () => void) {
  listeners.add(listener);
  // Signing in or out changes whose teams these are.
  const stop = subscribeAccount(() => {
    if (accountSnapshot().signedIn !== loadedFor) void loadTeams();
  });
  if (loadedFor === null) void loadTeams();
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

export async function createTeam(name: string) {
  const made = detail(await accountCall<RawDetail>('/teams', send('POST', { name })));
  await loadTeams();
  return made;
}
export const teamDetail = async (id: string) =>
  detail(await accountCall<RawDetail>(`/teams/${id}`));
export const inviteToTeam = async (id: string, email: string) =>
  detail(await accountCall<RawDetail>(`/teams/${id}/invites`, send('POST', { email })));
export const cancelInvite = async (id: string, invite: number) =>
  detail(await accountCall<RawDetail>(`/teams/${id}/invites/${invite}`, send('DELETE')));
export const allowPublishing = async (id: string, member: number, allowed: boolean) =>
  detail(
    await accountCall<RawDetail>(
      `/teams/${id}/members/${member}`,
      send('PATCH', { can_publish: allowed }),
    ),
  );
/** The creator removes someone, or a member leaves (member = themselves). */
export async function removeFromTeam(id: string, member: number, leaving: boolean) {
  await accountCall(`/teams/${id}/members/${member}`, send('DELETE'));
  if (leaving) await loadTeams();
}
