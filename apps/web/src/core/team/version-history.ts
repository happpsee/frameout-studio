import type { TeamVersion } from './team-library';

/** Keep the service's order, including ties. Positions only identify rows in this response.
 * A project's saved number can identify a publication only if its group has a single record. */
export function versionHistory(versions: TeamVersion[]) {
  const groups = new Map<number, TeamVersion[]>();
  for (const version of versions) {
    const group = groups.get(version.number);
    if (group) group.push(version);
    else groups.set(version.number, [version]);
  }
  return Array.from(groups, ([number, records]) => ({
    number,
    records,
    unique: records.length === 1 ? records[0] : undefined,
  }));
}
