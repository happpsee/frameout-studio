import { msg } from '../../i18n';
import { accountCall } from '../../shell/settings/account';

export type Grant = { membership_id?: string; user_id: number; edit: boolean; deliver: boolean };
export type Series = {
  id: string;
  title: string;
  revision: number;
  grants: Grant[];
  edit: boolean;
  deliver: boolean;
};
export const fresh = (): Series => ({
  id: '',
  title: '',
  revision: 0,
  grants: [],
  edit: true,
  deliver: true,
});
type Key = 'view' | 'edit' | 'deliver';
export function changeGrant(rows: Grant[], id: number, key: Key, on: boolean) {
  const prev = rows.find(row => row.user_id === id) ?? { user_id: id, edit: false, deliver: false };
  const rest = rows.filter(row => row.user_id !== id);
  if (key === 'view' && !on) return rest;
  return [...rest, key === 'view' ? prev : { ...prev, [key]: on }];
}

function validSeries(item: Series) {
  return (
    typeof item?.id === 'string' &&
    /^[\w-]{1,64}$/.test(item.id) &&
    typeof item.title === 'string' &&
    Boolean(item.title.trim()) &&
    Number.isSafeInteger(item.revision) &&
    item.revision > 0 &&
    typeof item.edit === 'boolean' &&
    typeof item.deliver === 'boolean' &&
    Array.isArray(item.grants) &&
    item.grants.every(
      grant =>
        Number.isSafeInteger(grant?.user_id) &&
        grant.user_id > 0 &&
        typeof grant.edit === 'boolean' &&
        typeof grant.deliver === 'boolean',
    ) &&
    new Set(item.grants.map(grant => grant.user_id)).size === item.grants.length
  );
}
function checked(items: Series[]) {
  if (
    !Array.isArray(items) ||
    !items.every(validSeries) ||
    new Set(items.map(item => item.id)).size !== items.length
  ) {
    throw new Error(msg('剧集列表格式有误', 'Invalid series list'));
  }
  return items;
}

const path = (teamId: string) => '/teams/' + teamId + '/series';
export async function loadSeries(teamId: string) {
  return checked(await accountCall<Series[]>(path(teamId)));
}

type Created = { created_id: string; series: Series[] };
export async function saveSeries(teamId: string, draft: Series) {
  const result = await accountCall<Series[] | Created>(
    path(teamId) + (draft.id ? '/' + draft.id : ''),
    {
      method: draft.id ? 'PATCH' : 'POST',
      body: JSON.stringify({
        title: draft.title.trim(),
        revision: draft.revision,
        grants: draft.grants,
        ...(!draft.id && { include_created: true }),
      }),
    },
  );
  const items = checked(Array.isArray(result) ? result : result?.series);
  // Never infer the created ID from sort order, title, or the difference between two lists.
  const id = draft.id || (!Array.isArray(result) && result.created_id);
  const updated = items.find(item => item.id === id);
  if (draft.id && (!updated || updated.revision <= draft.revision)) {
    throw new Error(
      msg('未能确认保存结果，请刷新后核对。', 'Could not verify the save. Refresh to check.'),
    );
  }
  return { items, updated };
}
