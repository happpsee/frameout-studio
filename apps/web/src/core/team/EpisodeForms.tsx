import { useState } from 'react';
import { msg } from '../../i18n';
import type { TeamDetail } from './teams';
import type { Series } from './SeriesAccess';
import { post, teamPath, type Cut, type Run } from './episodes';
type Props = { team: TeamDetail };
export function EpisodeForm({
  series,
  team,
  cut,
  run,
  close,
}: Props & { series: Series[]; cut?: Cut; run: Run; close: () => void }) {
  const [show, changeShow] = useState(cut ? (cut.series_id ?? '') : (series[0]?.id ?? ''));
  const [title, setTitle] = useState(cut?.title ?? '');
  const [editor, selectEditor] = useState(String(cut?.editor_id ?? ''));
  return (
    <form
      className="fo-cut-row"
      onSubmit={e => {
        e.preventDefault();
        void run(
          post(
            teamPath(team) + (cut ? '/' + cut.id : ''),
            {
              title: title.trim(),
              series_id: show || null,
              editor_id: !show && editor ? Number(editor) : null,
            },
            cut ? 'PATCH' : 'POST',
          ),
        );
      }}
    >
      <input
        required
        maxLength={80}
        aria-label={msg('分集名称', 'Episode title')}
        placeholder={msg('分集名称', 'Episode title')}
        value={title}
        onChange={e => setTitle(e.target.value)}
      />
      {series.length > 0 && (
        <label>
          {msg('所属剧集', 'Series')}{' '}
          <select value={show} onChange={event => changeShow(event.target.value)}>
            <option value="">{msg('未归剧 · 团队可见', 'No series · whole team')}</option>
            {series.map(item => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {!show && (
        <label>
          {msg('本集剪辑', 'Editor')}{' '}
          <select value={editor} onChange={e => selectEditor(e.target.value)}>
            <option value="">{msg('仅创建者审片', 'Owner only')}</option>
            {team.members
              .filter(m => !m.owner)
              .map(m => (
                <option key={m.userId} value={m.userId}>
                  {m.email}
                </option>
              ))}
          </select>
        </label>
      )}
      <button className="is-primary" disabled={!title.trim()}>
        {msg('保存', 'Save')}
      </button>
      <button type="button" onClick={close}>
        {msg('取消', 'Cancel')}
      </button>
    </form>
  );
}

export function Assignment({
  team,
  path,
  run,
  deliverers,
}: Props & { path: string; run: Run; deliverers: number[] }) {
  const [first, setFirst] = useState('1');
  const [last, setLast] = useState('1');
  const [artist, setArtist] = useState('');
  const [replace, setReplace] = useState(false);
  return (
    <form
      className="fo-cut-row fo-cut-assign"
      onSubmit={async e => {
        e.preventDefault();
        if (
          await run(
            post(path + '/assign', {
              first: Number(first),
              last: Number(last),
              assignee_id: Number(artist),
              reassign: replace,
            }),
            Number(first),
          )
        )
          setReplace(false);
      }}
    >
      <label>
        {msg('起始镜号', 'First shot')}{' '}
        <input
          type="number"
          min={1}
          max={9999}
          value={first}
          required
          onChange={e => setFirst(e.target.value)}
        />
      </label>
      <label>
        {msg('截止镜号', 'Last shot')}{' '}
        <input
          type="number"
          min={Number(first) || 1}
          max={Math.min(9999, Number(first) + 199)}
          value={last}
          required
          onChange={e => setLast(e.target.value)}
        />
      </label>
      <select
        required
        aria-label={msg('负责人', 'Assignee')}
        value={artist}
        onChange={e => setArtist(e.target.value)}
      >
        <option value="">{msg('选择负责人', 'Choose assignee')}</option>
        {team.members
          .filter(m => deliverers.includes(m.userId))
          .map(m => (
            <option key={m.userId} value={m.userId}>
              {m.email}
            </option>
          ))}
      </select>
      <label>
        <input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} />{' '}
        {msg('允许改派', 'Reassign')}
      </label>
      <button className="is-primary" disabled={!artist}>
        {msg('分配镜头', 'Assign shots')}
      </button>
    </form>
  );
}
