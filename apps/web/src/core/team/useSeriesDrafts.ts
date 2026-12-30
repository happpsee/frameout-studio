import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import { accountSnapshot } from '../../shell/settings/account';
import { fresh, saveSeries, type Series } from './series-access';
import type { TeamDetail, TeamMember } from './teams';

export type SeriesProps = {
  team: TeamDetail;
  series: Series[];
  onChange: (items: Series[]) => void;
  onReload?: () => void;
  onSaving?: (busy: boolean) => void;
};
type Entry = {
  value: Series;
  members: TeamMember[];
  rejected?: boolean;
  uncertain?: boolean;
};

// Freeze each grant when selected. A later refresh must not retarget it to a rejoined member.
function snapshot(value: Series, members: TeamMember[]): Series {
  return {
    ...value,
    grants: value.grants.map(grant =>
      'membership_id' in grant
        ? grant
        : {
            ...grant,
            membership_id: members.find(m => m.userId === grant.user_id)?.membershipId,
          },
    ),
  };
}

function missingGrants(draft: Series, members: TeamMember[], entry?: Entry) {
  return draft.grants.filter(grant => {
    const person = members.find(member => member.userId === grant.user_id);
    const previous = entry?.members.find(member => member.userId === grant.user_id);
    return (
      !person ||
      person.owner ||
      person.membershipId !== grant.membership_id ||
      (previous && person.email !== previous.email)
    );
  });
}

export function useSeriesDrafts({ team, series, onChange, onReload, onSaving }: SeriesProps) {
  const [selected, setSelected] = useState(series[0]?.id ?? '');
  const [drafts, setDrafts] = useState(new Map<string, Entry>());
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const { sessionId } = accountSnapshot();
  const current = () => active.current && accountSnapshot().sessionId === sessionId;
  useEffect(() => {
    active.current = true;
    return () => void (active.current = false);
  }, []);

  const entry = drafts.get(selected);
  const latest = series.find(item => item.id === selected);
  const draft = entry?.value ?? snapshot(latest ?? fresh(), team.members);
  const conflict =
    Boolean(selected) && (!latest || latest.revision !== draft.revision || !!entry?.rejected);
  const missing = missingGrants(draft, team.members, entry);
  const remember = (next?: Entry) => {
    setDrafts(before => {
      const result = new Map(before);
      if (next) result.set(selected, next);
      else result.delete(selected);
      return result;
    });
    setError('');
    setSaved('');
  };
  const change = (value: Series) =>
    remember({
      ...entry,
      value: snapshot(value, team.members),
      members: entry?.members ?? team.members,
    });
  const choose = (id: string) => {
    setSelected(id);
    setError('');
    setSaved('');
  };
  const canSave = !!draft.title.trim() && !conflict && !missing.length && !entry?.uncertain;
  async function save() {
    if (!current() || busy || !canSave) return;
    setBusy(true);
    onSaving?.(true);
    setError('');
    setSaved('');
    try {
      const { items, updated } = await saveSeries(team.id, draft);
      if (!current()) return;
      onChange(items);
      remember();
      setSelected(updated?.id ?? '');
      setSaved(
        !updated
          ? msg(
              '已新建剧集，但服务未标明剧集编号。请在列表中核对并手动选择。',
              'Series created. The server did not identify it. Check the list and select it manually.',
            )
          : updated.revision > draft.revision + 1
            ? msg(
                '已保存，之后又有更新。请核对当前权限。',
                'Saved, then changed again. Review the latest access.',
              )
            : msg(
                '已保存，分集设置中可选择此剧。',
                'Saved. Choose this series in episode settings.',
              ),
      );
    } catch (reason) {
      if (!current()) return;
      const { code, status } = (reason ?? {}) as { code?: string; status?: number };
      if (code === 'SERIES_CHANGED') {
        remember({
          ...entry,
          value: draft,
          members: entry?.members ?? team.members,
          rejected: true,
        });
        onReload?.();
      } else if (code === 'INVALID_GRANT' || code === 'MEMBERSHIP_CHANGED') {
        setError(
          msg('成员已变更，请重新核对授权。', 'Membership changed. Review the granted access.'),
        );
        onReload?.();
      } else if (status === 401 || status === 403 || status === 404) {
        setError(
          msg(
            '无法保存，请核对登录和团队权限。',
            'Cannot save. Check your sign-in and team access.',
          ),
        );
        onReload?.();
      } else if (!draft.id && (!status || status >= 500)) {
        // A lost POST response is not proof that creation failed. Never retry it on a read.
        remember({
          ...entry,
          value: draft,
          members: entry?.members ?? team.members,
          uncertain: true,
        });
        onReload?.();
      } else {
        setError(
          reason instanceof Error ? reason.message : msg('未能保存权限', 'Could not save access.'),
        );
      }
    } finally {
      if (current()) {
        setBusy(false);
        onSaving?.(false);
      }
    }
  }
  const discard = () => {
    remember();
    if (!latest) setSelected('');
  };
  return {
    selected,
    drafts,
    entry,
    draft,
    latest,
    conflict,
    missing,
    canSave,
    saved,
    error,
    busy,
    save,
    change,
    choose,
    discard,
    acknowledge: () => {
      if (entry)
        remember({
          ...entry,
          rejected: false,
          uncertain: false,
          value: { ...draft, revision: latest?.revision ?? draft.revision },
        });
    },
    removeMissing: () =>
      change({ ...draft, grants: draft.grants.filter(row => !missing.includes(row)) }),
  };
}
