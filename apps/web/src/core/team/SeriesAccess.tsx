import { msg } from '../../i18n';
import { changeGrant, type Grant, type Series } from './series-access';
import { useSeriesDrafts, type SeriesProps } from './useSeriesDrafts';
import type { TeamMember } from './teams';
import './SeriesAccess.css';

export { changeGrant, type Series } from './series-access';

type Drafts = ReturnType<typeof useSeriesDrafts>;

function access(row?: Grant) {
  if (!row) return msg('无权限', 'No access');
  return [
    msg('能看', 'View'),
    row.edit && msg('能改', 'Edit'),
    row.deliver && msg('能交付', 'Deliver'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function Differences({
  draft,
  latest,
  members,
}: {
  draft: Series;
  latest: Series;
  members: TeamMember[];
}) {
  const users = new Set([...draft.grants, ...latest.grants].map(row => row.user_id));
  const rows: string[][] = [];
  if (draft.title !== latest.title) rows.push([msg('剧名', 'Title'), latest.title, draft.title]);
  for (const id of users) {
    const remote = access(latest.grants.find(row => row.user_id === id));
    const local = access(draft.grants.find(row => row.user_id === id));
    if (remote !== local)
      rows.push([members.find(person => person.userId === id)?.email ?? '#' + id, remote, local]);
  }
  if (!rows.length)
    return (
      <p>
        {msg('剧名和权限与服务器一致。', 'The title and permissions already match the server.')}
      </p>
    );
  return (
    <table>
      <thead>
        <tr>
          <th>{msg('差异', 'Changes')}</th>
          <th>{msg('服务器', 'Server')}</th>
          <th>{msg('本地草稿', 'Local draft')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([who, remote, local]) => (
          <tr key={who}>
            <th scope="row">{who}</th>
            <td>{remote}</td>
            <td>{local}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Review({ model, members }: { model: Drafts; members: TeamMember[] }) {
  const { entry, error, draft, latest, conflict, missing, removeMissing, discard, acknowledge } =
    model;
  if (!error && !conflict && !missing.length && !entry?.uncertain) return null;
  return (
    <div className="fo-series-review" role="alert">
      {error && <p>{error}</p>}
      {entry?.uncertain && (
        <>
          <strong>
            {msg(
              '未能确认新建结果，请先在列表中核对。',
              'Creation could not be verified. Check the list first.',
            )}
          </strong>
          <div className="fo-cut-row">
            <button type="button" onClick={discard}>
              {msg('清空新建草稿', 'Discard new draft')}
            </button>
            <button type="button" onClick={acknowledge}>
              {msg('确认未创建，恢复编辑', 'Not created. Resume editing')}
            </button>
          </div>
        </>
      )}
      {conflict && (
        <>
          {latest ? (
            <>
              <strong>
                {msg(
                  `剧集权限已变更。草稿基于第 ${draft.revision} 版，服务器为第 ${latest.revision} 版。`,
                  `Series access changed. Your draft uses revision ${draft.revision}. The server is at revision ${latest.revision}.`,
                )}
              </strong>
              <Differences draft={draft} latest={latest} members={members} />
              <p>
                {msg(
                  '使用服务器版本会丢弃这份草稿。保留草稿后需再次保存，届时将替换服务器上的剧名和全部权限。',
                  'Using the server version discards this draft. Keeping it lets you edit before saving again. Saving replaces the server title and all permissions.',
                )}
              </p>
            </>
          ) : (
            <p>
              {msg(
                '服务器列表里已找不到这部剧。请刷新或放弃这份草稿。',
                'This series is no longer listed. Refresh or discard the draft.',
              )}
            </p>
          )}
          <div className="fo-cut-row">
            <button type="button" onClick={discard}>
              {latest
                ? msg('使用服务器版本', 'Use server version')
                : msg('放弃草稿', 'Discard draft')}
            </button>
            {latest && latest.revision > draft.revision && (
              <button type="button" onClick={acknowledge}>
                {msg('保留草稿继续编辑', 'Keep editing my draft')}
              </button>
            )}
          </div>
        </>
      )}
      {!!missing.length && (
        <>
          <strong>
            {msg(
              '成员已离队或重新加入，请移除失效授权后重新选择',
              'These members left or rejoined. Remove the stale grants, then select members again.',
            )}
          </strong>
          <p>
            {missing
              .map(
                row =>
                  entry?.members.find(person => person.userId === row.user_id)?.email ??
                  '#' + row.user_id,
              )
              .join(', ')}
          </p>
          <div className="fo-cut-row">
            <button type="button" onClick={removeMissing}>
              {msg('移除失效授权', 'Remove invalid grants')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export default function SeriesAccess(props: SeriesProps) {
  const { team, series, onReload } = props;
  const model = useSeriesDrafts(props);
  const { busy, selected, draft, drafts, change, choose, saved, save, canSave } = model;
  return (
    <fieldset className="fo-cut fo-series" disabled={busy}>
      <div className="fo-cut-row fo-series-controls">
        <select
          aria-label={msg('选择剧集', 'Select series')}
          value={selected}
          onChange={event => choose(event.target.value)}
        >
          <option value="">
            {msg('新建剧集', 'Create series')}
            {drafts.has('') ? ' *' : ''}
          </option>
          {series.map(s => (
            <option key={s.id} value={s.id}>
              {s.title}
              {series.some(t => s.id !== t.id && s.title === t.title) ? ' · ' + s.id : ''}
              {drafts.has(s.id) ? ' *' : ''}
            </option>
          ))}
          {[...drafts].map(
            ([id, entry]) =>
              id &&
              !series.some(item => item.id === id) && (
                <option key={id} value={id}>
                  {entry.value.title + ' *'}
                </option>
              ),
          )}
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
          disabled={!canSave}
          onClick={() => void save()}
        >
          {busy ? msg('正在保存…', 'Saving…') : msg('保存权限', 'Save access')}
        </button>
        {onReload && (
          <button type="button" onClick={onReload}>
            {msg('刷新剧集', 'Refresh series')}
          </button>
        )}
      </div>
      {saved && <span role="status">{saved}</span>}
      {!!drafts.size && (
        <small className="fo-series-unsaved">
          {msg(
            '带 * 的剧集有未保存的草稿。离开团队或刷新页面后草稿会丢失。',
            'Series marked * have unsaved drafts. Leaving this team or reloading the page discards them.',
          )}
        </small>
      )}
      <Review model={model} members={team.members} />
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
