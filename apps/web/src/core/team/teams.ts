// The teams the signed-in 帧外账号 belongs to. A team shares assets; each member's projects and
// canvases stay their own. Signed out, or before the service knows of teams, there are none, and
// every project is personal.
import { accountCall, accountSnapshot, subscribeAccount } from '../../shell/settings/account';

export interface Team {
  id: string;
  name: string;
}

let teams: Team[] = [];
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
    ? await accountCall<{ teams?: unknown[] }>('/teams').catch(() => null)
    : null;
  teams = (reply?.teams ?? []).map(cleanTeam).filter((team): team is Team => Boolean(team));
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
