import { useState } from 'react';
import { msg } from '../../i18n';
import { accountCall } from '../../shell/settings/account';
import type { TeamDetail } from './teams';

type Grant = { user_id: number; edit: boolean; deliver: boolean };
export type Series = {
  id: string;
  title: string;
  revision: number;
  grants: Grant[];
  edit: boolean;
  deliver: boolean;
};
const fresh = (): Series => ({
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

type Props = { team: TeamDetail; series: Series[]; onChange: (items: Series[]) => void };
export default function SeriesAccess({ team, series, onChange }: Props) {
  const [draft, setDraft] = useState<Series>(series[0] ?? fresh());
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const change = (item: Series) => {
    setDraft(item);
    setError('');
    setSaved(false);
  };
  async function save() {
    setBusy(true);
    setError('');
    try {
      const values = await accountCall<Series[]>(
        '/teams/' + team.id + '/series' + (draft.id ? '/' + draft.id : ''),
        {
          method: draft.id ? 'PATCH' : 'POST',
          body: JSON.stringify({
            title: draft.title.trim(),
            revision: draft.revision,
            grants: draft.grants,
          }),
        },
      );
      onChange(values);
      const updated = values.find(item =>
        draft.id ? item.id === draft.id : !series.some(prev => prev.id === item.id),
      );
      if (updated) setDraft(updated);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : msg('未能保存权限', 'Could not save access.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="fo-cut fo-series" disabled={busy}>
      <div className="fo-cut-row">
        <select
          aria-label={msg('选择剧集', 'Select series')}
          value={draft.id}
          onChange={event => change(series.find(s => s.id === event.target.value) ?? fresh())}
        >
          <option value="">{msg('新建剧集', 'Create series')}</option>
          {series.map(s => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <input
          aria-label={msg('剧名', 'Series title')}
          maxLength={80}
          value={draft.title}
          placeholder={msg('输入剧名', 'Series title')}
          onChange={event => change({ ...draft, title: event.target.value })}
        />
        <button
          type="button"
          className="is-primary"
          disabled={!draft.title.trim()}
          onClick={() => void save()}
        >
          {msg('保存权限', 'Save access')}
        </button>
        {saved && (
          <span role="status">
            {msg(
              '已保存，分集设置中可选择此剧。',
              'Saved. Choose this series in episode settings.',
            )}
          </span>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      <p>
        {msg(
          '权限适用于这部剧的所有分集。能改的成员可以分配镜头、留言和审片。能交付的成员只能交付自己负责的镜头。',
          'Access applies to every episode in this series. Editors assign and review shots. Contributors can deliver their own assignments.',
        )}
      </p>
      <table>
        <thead>
          <tr>
            <th>{msg('成员', 'Member')}</th>
            <th>{msg('能看', 'View')}</th>
            <th>{msg('能改', 'Edit')}</th>
            <th>{msg('能交付', 'Deliver')}</th>
          </tr>
        </thead>
        <tbody>
          {team.members.map(person => {
            const row = draft.grants.find(r => r.user_id === person.userId);
            return (
              <tr key={person.userId}>
                <th scope="row">
                  {person.email}
                  {person.owner && <span>{msg(' · 创建者', ' · Owner')}</span>}
                </th>
                {(['view', 'edit', 'deliver'] as const).map(key => (
                  <td key={key}>
                    <input
                      type="checkbox"
                      aria-label={
                        person.email +
                        ' ' +
                        {
                          view: msg('能看', 'View'),
                          edit: msg('能改', 'Edit'),
                          deliver: msg('能交付', 'Deliver'),
                        }[key]
                      }
                      disabled={person.owner}
                      checked={person.owner || (key === 'view' ? !!row : !!row?.[key])}
                      onChange={e =>
                        change({
                          ...draft,
                          grants: changeGrant(draft.grants, person.userId, key, e.target.checked),
                        })
                      }
                    />
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p>
        {msg(
          '新剧默认只对创建者开放。勾选能改或能交付会同时开放查看。取消能看会移除该成员的全部剧集权限。',
          'New series are private to the owner. Edit and deliver include view access. Clearing view removes all access to this series.',
        )}
      </p>
    </fieldset>
  );
}
