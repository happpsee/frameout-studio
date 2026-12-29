import { useEffect, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall } from '../../shell/settings/account';
import { nameOf, post, statusName, teamPath, type Cut, type Episode, type Run } from './episodes';
import EpisodeDelivery from './EpisodeDelivery';
import EpisodeReview from './EpisodeReview';
import type { TeamDetail } from './teams';
import './episodes.css';

const reason = (error: unknown) =>
  error instanceof Error ? error.message : msg('无法打开成片', 'Could not load the cut.');
type Props = { team: TeamDetail };

function useEpisode(team: TeamDetail) {
  const root = teamPath(team);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [cut, setCut] = useState<Cut>();
  const [focus, setFocus] = useState<number>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<'new' | 'edit'>();
  const [playing, setPlaying] = useState(false);
  const [refresh, reload] = useState<{ id?: string }>({});

  useEffect(() => {
    let active = true;
    async function load() {
      setBusy(true);
      setError('');
      try {
        const items = await accountCall<Episode[]>(root);
        if (!active) return;
        const id = items.find(item => item.id === refresh.id)?.id ?? items[0]?.id;
        const current = id ? await accountCall<Cut>(root + '/' + id) : undefined;
        if (!active) return;
        setEpisodes(items);
        setCut(current);
      } catch (e) {
        if (active) {
          setCut(undefined);
          setEpisodes([]);
          setError(reason(e));
        }
      } finally {
        if (active) setBusy(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [root, refresh]);

  const run: Run = async (request, number) => {
    setBusy(true);
    setError('');
    try {
      const updated = await request;
      setEpisodes(items => [
        ...items.filter(item => item.id !== updated.id),
        { id: updated.id, title: updated.title, editor_id: updated.editor_id },
      ]);
      setCut(updated);
      if (number !== undefined || cut?.id !== updated.id) setFocus(number);
      setForm(undefined);
      setPlaying(false);
      return true;
    } catch (e) {
      setError(reason(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    root,
    episodes,
    cut,
    focus,
    setFocus,
    playing,
    setPlaying,
    form,
    setForm,
    busy,
    error,
    run,
    reload,
  };
}

export default function TeamEpisodes({ team }: Props) {
  const view = useEpisode(team);
  const { root, cut, focus, setFocus, playing, setPlaying, form, setForm, busy, error, run } = view;
  const path = root + '/' + cut?.id;
  const shot = cut?.shots.find(item => item.number === focus) ?? cut?.shots[0];
  const clips = cut?.shots.filter(item => item.takes.length) ?? [];

  const next = clips.find(item => item.number > (shot?.number ?? 0));
  return (
    <fieldset className="fo-cut" disabled={busy} aria-label={msg('分集成片', 'Episode cuts')}>
      <EpisodeHeader team={team} view={view} />
      {form && (
        <EpisodeForm
          key={form}
          team={team}
          cut={form === 'edit' ? cut : undefined}
          run={run}
          close={() => setForm(undefined)}
        />
      )}
      {busy && <span role="status">{msg('处理中…', 'Working…')}</span>}
      {error && <span role="alert">{error}</span>}
      {!busy && !error && !cut && !form && (
        <p>
          {msg(
            '团队创建者新建分集后，可在这里分配、交付和审核镜头。',
            'The team owner can create an episode to assign, deliver and review shots here.',
          )}
        </p>
      )}
      {cut && (
        <>
          {cut.can_direct && <Assignment key={cut.id} team={team} path={path} run={run} />}
          {!shot && <p>{msg('本集还没分配镜头。', 'No shots assigned yet.')}</p>}
          {shot && (
            <div className="fo-cut-layout">
              <div className="fo-cut-list" aria-label={msg('镜头分工', 'Assignments')}>
                {cut.shots.map(item => (
                  <button
                    type="button"
                    key={item.number}
                    aria-pressed={shot.number === item.number}
                    onClick={() => {
                      setPlaying(false);
                      setFocus(item.number);
                    }}
                  >
                    <span>{String(item.number).padStart(2, '0')}</span>
                    <span>
                      {nameOf(team, item.assignee_id)}
                      {item.takes[0]?.notes.some(n => n.mention_id === cut.me) && (
                        <strong>{msg('@我', '@me')}</strong>
                      )}
                    </span>
                    <b data-state={item.status}>{statusName(item.status)}</b>
                  </button>
                ))}
              </div>
              <div
                key={cut.id + '-' + shot.number + '-' + shot.takes.length}
                className="fo-cut-detail"
              >
                <h2>
                  {msg('镜头 ' + shot.number, 'Shot ' + shot.number)} ·{' '}
                  {nameOf(team, shot.assignee_id)}{' '}
                  <b data-state={shot.status}>{statusName(shot.status)}</b>
                </h2>
                {shot.takes.length > 0 && (
                  <EpisodeReview
                    team={team}
                    shot={shot}
                    path={path}
                    canDirect={cut.can_direct}
                    run={run}
                    playing={playing}
                    next={() => (next ? setFocus(next.number) : setPlaying(false))}
                  />
                )}
                {shot.assignee_id === cut.me && ['assigned', 'redo'].includes(shot.status) ? (
                  <EpisodeDelivery path={path} shot={shot} run={run} />
                ) : (
                  !shot.takes.length && (
                    <p>
                      {msg(
                        '等待负责人从自己的画布交付视频。',
                        'Waiting for a video from the assignee.',
                      )}
                    </p>
                  )
                )}
              </div>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}

function EpisodeForm({
  team,
  cut,
  run,
  close,
}: Props & { cut?: Cut; run: Run; close: () => void }) {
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
            { title: title.trim(), editor_id: editor ? Number(editor) : null },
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
      <button className="is-primary" disabled={!title.trim()}>
        {msg('保存', 'Save')}
      </button>
      <button type="button" onClick={close}>
        {msg('取消', 'Cancel')}
      </button>
    </form>
  );
}

function Assignment({ team, path, run }: Props & { path: string; run: Run }) {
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
        {team.members.map(m => (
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

function EpisodeHeader({ team, view }: Props & { view: ReturnType<typeof useEpisode> }) {
  const { root, episodes, cut, run, playing, setPlaying, setFocus, reload, setForm } = view;
  const clips = cut?.shots.filter(item => item.takes.length) ?? [];
  const approved = cut?.shots.filter(item => item.status === 'approved').length ?? 0;
  return (
    <div className="fo-cut-row fo-cut-top">
      {episodes.length > 0 && (
        <select
          aria-label={msg('分集成片', 'Episode cut')}
          value={cut?.id ?? ''}
          onChange={e => void run(accountCall<Cut>(root + '/' + e.target.value))}
        >
          {episodes.map(ep => (
            <option key={ep.id} value={ep.id}>
              {ep.title}
            </option>
          ))}
        </select>
      )}
      {cut && (
        <span>
          {msg(
            `共 ${cut.shots.length} 镜 · 已交付 ${clips.length} · 通过 ${approved}`,
            `${cut.shots.length} shots · ${clips.length} delivered · ${approved} approved`,
          )}
        </span>
      )}
      {clips.length > 0 && (
        <button
          className="is-primary"
          type="button"
          onClick={() => {
            setPlaying(!playing);
            if (!playing) setFocus(clips[0].number);
          }}
        >
          {playing ? msg('停止连播', 'Stop autoplay') : msg('连播成片', 'Play cut')}
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          setPlaying(false);
          reload({ id: cut?.id });
        }}
      >
        {msg('刷新', 'Refresh')}
      </button>
      {team.owner && cut && (
        <button type="button" onClick={() => setForm('edit')}>
          {msg('分集设置', 'Settings')}
        </button>
      )}
      {team.owner && (
        <button type="button" onClick={() => setForm('new')}>
          {msg('新建分集', 'New episode')}
        </button>
      )}
    </div>
  );
}
