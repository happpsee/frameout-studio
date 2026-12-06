// Personal and team projects in the project list: which teams there are, a switch between them,
// and where a new project goes. Shown only once the user is in a team or has a team project.
import { useSyncExternalStore } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { msg } from '../../i18n';
import type { ProjectSummary } from '../../core/project/projects';
import { subscribeTeams, teamsSnapshot, type Team } from '../../core/team/teams';

/** 'all', 'personal', or a team's id. */
export type Owner = string;
export const ALL = 'all';
export const PERSONAL = 'personal';

export const ownerOf = (project: ProjectSummary): Owner => project.team?.id ?? PERSONAL;

/** The user's teams, and teams their projects name that the service did not (offline, or left). */
export function useOwners(projects: ProjectSummary[]): Team[] {
  const teams = useSyncExternalStore(subscribeTeams, teamsSnapshot);
  const known = new Map(teams.map(team => [team.id, team]));
  for (const project of projects)
    if (project.team && !known.has(project.team.id)) known.set(project.team.id, project.team);
  return [...known.values()];
}

const teamName = (team: Team) => team.name || msg('未命名团队', 'Untitled team');
export const ownerLabel = (owner: Owner, teams: Team[]) => {
  if (owner === PERSONAL) return msg('个人', 'Personal');
  const team = teams.find(item => item.id === owner);
  return team ? teamName(team) : msg('全部', 'All');
};

/** The list's title, which switches between all, personal and each team's projects. */
export function OwnerSwitch(props: {
  owner: Owner;
  teams: Team[];
  projects: ProjectSummary[];
  onOwner: (owner: Owner) => void;
}) {
  const count = (owner: Owner) =>
    owner === ALL
      ? props.projects.length
      : props.projects.filter(project => ownerOf(project) === owner).length;
  const title = (owner: Owner) =>
    owner === ALL
      ? msg('全部项目', 'All projects')
      : owner === PERSONAL
        ? msg('个人项目', 'Personal projects')
        : msg(
            `${ownerLabel(owner, props.teams)}的项目`,
            `${ownerLabel(owner, props.teams)} projects`,
          );
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="fo-lobby-owner-switch">
        {title(props.owner)}
        <span aria-hidden="true">▾</span>
      </DropdownMenu.Trigger>
      {/* No portal: the menu stays in the lobby, where its styles reach it. */}
      <DropdownMenu.Content className="fo-lobby-owner-menu" align="start" sideOffset={6}>
        <DropdownMenu.RadioGroup value={props.owner} onValueChange={props.onOwner}>
          {[ALL, PERSONAL, ...props.teams.map(team => team.id)].map(owner => (
            <DropdownMenu.RadioItem key={owner} value={owner}>
              {title(owner)}
              <span>{count(owner)}</span>
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

/** Where the new project goes: personal, or one of the user's teams. */
export function OwnerChoice(props: {
  value: Owner;
  teams: Team[];
  onChange: (owner: Owner) => void;
}) {
  return (
    <label className="fo-lobby-owner-choice">
      {msg('放在', 'In')}
      <select value={props.value} onChange={event => props.onChange(event.target.value)}>
        <option value={PERSONAL}>{msg('个人', 'Personal')}</option>
        {props.teams.map(team => (
          <option key={team.id} value={team.id}>
            {teamName(team)}
          </option>
        ))}
      </select>
    </label>
  );
}
