import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall } from '../../shell/settings/account';
import { nameOf, statusName, teamPath, type Cut, type Episode, type Run } from './episodes';
import { EpisodeForm, Assignment } from './EpisodeForms';
import type { Series } from './SeriesAccess';
import type { Notice } from './TeamInbox';
import EpisodeDelivery from './EpisodeDelivery';
import EpisodeReview, { type ReviewDraft } from './EpisodeReview';
import type { TeamDetail } from './teams';
import './episodes.css';

const reason = (error: unknown) =>
  error instanceof Error ? error.message : msg('无法打开成片', 'Could not load the cut.');
type Props = { team: TeamDetail };

function useEpisode(team: TeamDetail, target?: Notice) {
  const root = teamPath(team);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [cut, setCut] = useState<Cut>();
  const [focus, choose] = useState<number | undefined>(target?.number ?? undefined);
  const [notice, setNotice] = useState(target);
  const setFocus = (number?: number) => {
    choose(number);
    setNotice(undefined);
  };
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<'new' | 'edit'>();
  const [playing, setPlaying] = useState(false);
  const requested = useRef<string | null | undefined>(
    target ? (target.number === null ? null : target.episode_id) : undefined,
  );
  const [refresh, setRefresh] = useState(0);
  function reload(id?: string) {
    setPlaying(false);
    setForm(undefined);
    if (id) {
      setFocus();
      setCut(undefined);
    }
    requested.current = id ?? cut?.id ?? requested.current;
    setRefresh(value => value + 1);
  }

  useEffect(() => {
    let active = true;
    async function load() {
      setBusy(true);
      setError('');
      try {
        const items = await accountCall<Episode[]>(root);
        if (!active) return;
        if (!Array.isArray(items)) throw new Error();
        setEpisodes(items);
        const id = requested.current ?? items[0]?.id;
        if (requested.current === null || (id && !items.some(item => item.id === id))) {
          setCut(undefined);
          setError(
            msg('分集已移除，或你已无权查看。', 'This episode is no longer available to you.'),
          );
          return;
        }
        requested.current = id;
        const current = id ? await accountCall<Cut>(root + '/' + id) : undefined;
        if (!active) return;
        if (id && (current?.id !== id || !Array.isArray(current.shots))) throw new Error();
        setCut(current);
        choose(previous => previous ?? current?.shots[0]?.number);
      } catch {
        if (active) {
          setCut(undefined);
          setError(msg('无法加载分集，请重试。', 'Could not load the episode. Try again.'));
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
        {
          id: updated.id,
          title: updated.title,
          editor_id: updated.editor_id,
          series_id: updated.series_id,
        },
      ]);
      setCut(updated);
      if (number !== undefined || cut?.id !== updated.id)
        setFocus(number ?? updated.shots[0]?.number);
      requested.current = updated.id;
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
    notice,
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

type EpisodeProps = Props & {
  series: Series[];
  target?: Notice;
  reviews?: Map<string, ReviewDraft>;
  onReviewSaving?: (saving: boolean) => void;
};

export default function TeamEpisodes({
  team,
  series,
  target,
  reviews,
  onReviewSaving,
}: EpisodeProps) {
  const view = useEpisode(team, target);
  const { root, cut, focus, setFocus, playing, setPlaying, form, setForm, busy, error, run } = view;
  const path = root + '/' + cut?.id;
  const [drafts] = useState(() => reviews ?? new Map<string, ReviewDraft>());
  const shot = cut?.shots.find(item => item.number === focus);
  const clips = cut?.shots.filter(item => item.takes.length) ?? [];

  const missingVersion = view.notice && !shot?.takes.some(t => t.version === view.notice?.version);
  const next = clips.find(item => item.number > (shot?.number ?? 0));
  return (
    <fieldset className="fo-cut" disabled={busy} aria-label={msg('分集成片', 'Episode cuts')}>
      <EpisodeHeader team={team} view={view} series={series} />
      {form && (
        <EpisodeForm
          key={form}
          series={series}
          team={team}
          cut={form === 'edit' ? cut : undefined}
          run={run}
          close={() => setForm(undefined)}
        />
      )}
      {busy && <span role="status">{msg('处理中…', 'Working…')}</span>}
      {error && (
        <div className="fo-cut-row">
          <span role="alert">{error}</span>
          {!cut && (
            <button type="button" onClick={() => view.reload()}>
              {msg('重试', 'Retry')}
            </button>
          )}
        </div>
      )}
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
          {cut.can_direct && (
            <Assignment
              deliverers={cut.deliverers}
              key={cut.id}
              team={team}
              path={path}
              run={run}
            />
          )}
          {!shot && focus === undefined && (
            <p>{msg('本集还没分配镜头。', 'No shots assigned yet.')}</p>
          )}
          {!shot && focus !== undefined && (
            <p role="alert">
              {msg(
                '镜头 ' + focus + ' 已不存在。请刷新或选择其他镜头。',
                'Shot ' + focus + ' is unavailable. Refresh or select another shot.',
              )}
            </p>
          )}
          {cut.shots.length > 0 && (
            <div className="fo-cut-layout">
              <div className="fo-cut-list" aria-label={msg('镜头分工', 'Assignments')}>
                {cut.shots.map(item => (
                  <button
                    type="button"
                    key={item.number}
                    aria-pressed={shot?.number === item.number}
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
              {shot && (
                <div key={cut.id + '-' + shot.number} className="fo-cut-detail">
                  <h2>
                    {msg('镜头 ' + shot.number, 'Shot ' + shot.number)} ·{' '}
                    {nameOf(team, shot.assignee_id)}{' '}
                    <b data-state={shot.status}>{statusName(shot.status)}</b>
                  </h2>
                  {(shot.takes.length > 0 || view.notice) && (
                    <EpisodeReview
                      key={view.notice?.id ?? 'direct'}
                      team={team}
                      shot={shot}
                      path={path}
                      canDirect={cut.can_direct}
                      canComment={cut.can_comment}
                      viewers={cut.viewers}
                      drafts={drafts}
                      target={view.notice}
                      run={request => {
                        onReviewSaving?.(true);
                        return run(request).finally(() => onReviewSaving?.(false));
                      }}
                      playing={playing}
                      next={() => (next ? setFocus(next.number) : setPlaying(false))}
                    />
                  )}
                  {!missingVersion &&
                    (shot.assignee_id === cut.me &&
                    cut.deliverers.includes(cut.me) &&
                    ['assigned', 'redo'].includes(shot.status) ? (
                      <EpisodeDelivery key={shot.takes.length} path={path} shot={shot} run={run} />
                    ) : (
                      !shot.takes.length && (
                        <p>
                          {shot.assignee_id === null
                            ? msg(
                                '请由剪辑或团队创建者重新分配负责人。',
                                'An editor or the team owner can assign this shot again.',
                              )
                            : msg(
                                '等待负责人从自己的画布交付视频。',
                                'Waiting for a video from the assignee.',
                              )}
                        </p>
                      )
                    ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}

function EpisodeHeader({
  team,
  view,
  series,
}: Props & { view: ReturnType<typeof useEpisode>; series: Series[] }) {
  const { episodes, cut, playing, setPlaying, setFocus, reload, setForm } = view;
  const clips = cut?.shots.filter(item => item.takes.length) ?? [];
  const approved = cut?.shots.filter(item => item.status === 'approved').length ?? 0;
  return (
    <div className="fo-cut-row fo-cut-top">
      {episodes.length > 0 && (
        <select
          aria-label={msg('分集成片', 'Episode cut')}
          value={cut?.id ?? ''}
          onChange={e => reload(e.target.value)}
        >
          {!cut && (
            <option value="" disabled>
              {msg('选择分集', 'Choose episode')}
            </option>
          )}
          {episodes.map(ep => (
            <option key={ep.id} value={ep.id}>
              {ep.series_id && (series.find(item => item.id === ep.series_id)?.title ?? '') + ' · '}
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
      <button type="button" onClick={() => reload()}>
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
