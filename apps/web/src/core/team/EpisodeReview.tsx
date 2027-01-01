import { useEffect, useRef, useState, type RefObject } from 'react';
import { msg } from '../../i18n';
import { accountBytes } from '../../shell/settings/account';
import {
  nameOf,
  post,
  statusName,
  time,
  type Decision,
  type Run,
  type Slot,
  type Take,
} from './episodes';
import type { Notice } from './TeamInbox';
import type { TeamDetail } from './teams';
import './EpisodeReview.css';

export type ReviewDraft = { message: string; mention: string; membershipId?: string; at: number };
type Props = {
  team: TeamDetail;
  shot: Slot;
  path: string;
  canDirect: boolean;
  canComment?: boolean;
  viewers?: number[];
  target?: Notice;
  run: Run;
  next: () => void;
  playing: boolean;
  drafts?: Map<string, ReviewDraft>;
};

function position(ms: number) {
  return time(Math.floor(ms / 1000) * 1000).slice(0, -3) + '.' + String(ms % 1000).padStart(3, '0');
}

export default function EpisodeReview(props: Props) {
  const { shot, playing, target } = props;
  const [local] = useState(() => new Map<string, ReviewDraft>());
  const [version, select] = useState(target?.version ?? shot.takes[0]?.version);
  const [attempt, retry] = useState(0);
  // A refreshed list may have a newer delivery at index zero. Keep the chosen version.
  const take = playing ? shot.takes[0] : shot.takes.find(t => t.version === version);
  const latest = take === shot.takes[0];
  const at = target?.version === take?.version && !playing ? target?.at_ms : null;
  return (
    <div className="fo-cut-review">
      <div className="fo-cut-row">
        {shot.takes.length > 0 && (
          <select
            aria-label={msg('交付版本', 'Version')}
            disabled={playing}
            value={take?.version ?? ''}
            onChange={e => select(Number(e.target.value))}
          >
            {!take && (
              <option disabled value="">
                {msg('选择版本', 'Choose a version')}
              </option>
            )}
            {shot.takes.map(item => (
              <option key={item.id} value={item.version}>
                {msg('第 ' + item.version + ' 版', 'v' + item.version)} ·{' '}
                {nameOf(props.team, item.author_id)}
              </option>
            ))}
          </select>
        )}
        {take && !latest && (
          <span className="fo-cut-readonly">
            {msg('历史版本 · 仅供查看', 'Previous version · View only')}
          </span>
        )}
      </div>
      {!take ? (
        <p role="alert">
          {msg(
            '第 ' + version + ' 版已不存在。请刷新或选择其他版本。',
            'Version ' + version + ' is unavailable. Refresh or select another version.',
          )}
        </p>
      ) : (
        <ReviewPlayer
          key={take.id + ':' + attempt}
          {...props}
          drafts={props.drafts ?? local}
          take={take}
          latest={latest}
          targetMs={at ?? undefined}
          retry={() => retry(n => n + 1)}
        />
      )}
    </div>
  );
}

function useClip(team: string, take: string) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (error) return;
    let current = true;
    let src = '';
    const failed = () => {
      if (current)
        setError(
          msg(
            '视频加载失败，请检查网络或查看权限后重试。',
            'Could not load this video. Check your connection or access and try again.',
          ),
        );
    };
    const timer = window.setTimeout(failed, 60_000);
    void accountBytes('/teams/' + team + '/clips/' + take + '/video')
      .then(clip => {
        if (!current) return;
        src = URL.createObjectURL(clip);
        setUrl(src);
      })
      .catch(failed)
      .finally(() => window.clearTimeout(timer));
    return () => {
      current = false;
      window.clearTimeout(timer);
      if (src) URL.revokeObjectURL(src);
    };
  }, [team, take, error]);
  return { url, error, setError };
}

type PlayerProps = Props & {
  take: Take;
  latest: boolean;
  targetMs?: number;
  retry: () => void;
  drafts: Map<string, ReviewDraft>;
};
function ReviewPlayer(props: PlayerProps) {
  const { team, take, next, playing, latest, targetMs, retry, drafts } = props;
  const { url, error, setError } = useClip(team.id, take.id);
  const player = useRef<HTMLVideoElement>(null);
  const [start] = useState(() => (playing ? 0 : (targetMs ?? drafts.get(take.id)?.at ?? 0)));
  const [at, setAt] = useState(0);
  const [decoded, setDecoded] = useState(false);
  const [seeking, setSeeking] = useState(start > 0);
  const ready = decoded && !seeking && !error;
  const unplayable = msg(
    '无法播放这个版本。请重试或选择其他版本。',
    'Cannot play this version. Retry or choose another version.',
  );
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    if (!playing) return video.pause();
    let active = true;
    video.currentTime = 0;
    void video.play().catch(reason => {
      // Browser autoplay policy and a manual pause are not decoder failures.
      if (active && reason?.name !== 'NotAllowedError' && reason?.name !== 'AbortError')
        setError(unplayable);
    });
    return () => {
      active = false;
    };
  }, [playing, url, setError, unplayable]);

  function seek(ms: number) {
    const video = player.current;
    if (!video) return;
    if (
      !Number.isFinite(ms) ||
      ms < 0 ||
      ms > take.duration_ms ||
      ms > Math.round(video.duration * 1000)
    ) {
      setError(
        msg(
          '无法定位到这个时间点，请刷新分集。',
          'This time is outside the video. Refresh the episode.',
        ),
      );
      return;
    }
    video.pause();
    if (video.currentTime === ms / 1000 && !video.seeking) return setSeeking(false);
    setSeeking(true);
    video.currentTime = ms / 1000;
  }
  return (
    <>
      {error ? (
        <div className="fo-cut-media-error">
          <p role="alert">{error}</p>
          <button type="button" onClick={retry}>
            {msg('重试加载视频', 'Retry video')}
          </button>
        </div>
      ) : (
        <>
          {url && (
            <video
              src={url}
              ref={player}
              controls
              playsInline
              onLoadedMetadata={() => {
                if (start && !playing) seek(start);
              }}
              onLoadedData={() => setDecoded(true)}
              onSeeking={() => setSeeking(true)}
              onSeeked={e => {
                setAt(Math.round(e.currentTarget.currentTime * 1000));
                setSeeking(false);
              }}
              onTimeUpdate={e => setAt(Math.round(e.currentTarget.currentTime * 1000))}
              onError={() => setError(unplayable)}
              onEnded={latest && playing ? next : undefined}
            />
          )}
          {!ready && (
            <p role="status">
              {decoded ? msg('正在定位…', 'Seeking…') : msg('载入镜头…', 'Loading shot…')}
            </p>
          )}
        </>
      )}
      <div className="fo-cut-row fo-cut-position">
        <time>
          {position(at)} / {position(take.duration_ms)}
        </time>
        {targetMs !== undefined && (
          <button type="button" disabled={!ready} onClick={() => seek(targetMs)}>
            {msg('通知时间点 ', 'Notification time ')}
            {position(targetMs)}
          </button>
        )}
      </div>
      <OpinionForm {...props} player={player} ready={ready} start={start} />
      <Notes team={team} take={take} ready={ready} seek={seek} />
    </>
  );
}

function OpinionForm(
  props: PlayerProps & {
    player: RefObject<HTMLVideoElement | null>;
    ready: boolean;
    start: number;
  },
) {
  const {
    team,
    shot,
    path,
    run,
    canDirect,
    canComment = true,
    viewers,
    take,
    latest,
    drafts,
    player,
    ready,
    start,
  } = props;
  const [draft, setDraft] = useState(() => drafts.get(take.id));
  const members = team.members.filter(m => !viewers || viewers.includes(m.userId));
  const message = draft?.message ?? '';
  const mention =
    draft &&
    members.some(m => String(m.userId) === draft.mention && m.membershipId === draft.membershipId)
      ? draft.mention
      : '';
  const change = (text: string, person: string) => {
    const value = {
      message: text,
      mention: person,
      membershipId: members.find(m => String(m.userId) === person)?.membershipId,
      at:
        ready && player.current
          ? Math.round(player.current.currentTime * 1000)
          : (draft?.at ?? start),
    };
    if (text || person) drafts.set(take.id, value);
    else drafts.delete(take.id);
    setDraft(value);
  };
  async function send(decision?: Decision) {
    const video = player.current;
    if (!ready || !video || video.error || video.seeking || !latest || !canComment) return;
    video.pause();
    const saved = await run(
      post(path + '/review', {
        take_id: take.id,
        revision: shot.revision,
        at_ms: Math.min(take.duration_ms, Math.round(video.currentTime * 1000)),
        message: message.trim(),
        mention_id: mention ? Number(mention) : null,
        decision,
      }),
    );
    if (saved) {
      drafts.delete(take.id);
      setDraft(undefined);
    }
  }
  if (!latest)
    return message ? (
      <p>
        {msg('此版未发意见', 'Unsent note for this version')} · {message}
      </p>
    ) : null;
  if (!canComment) return null;
  return (
    <div className="fo-cut-opinion">
      <textarea
        rows={2}
        maxLength={1000}
        aria-label={msg('审片意见', 'Review note')}
        placeholder={msg('在当前时间点留言…', 'Leave a note at the current time…')}
        value={message}
        onChange={e => change(e.target.value, mention)}
        onFocus={() => player.current?.pause()}
      />
      <div className="fo-cut-row">
        <select
          aria-label={msg('提及成员', 'Mention member')}
          value={mention}
          onChange={e => change(message, e.target.value)}
        >
          <option value="">{msg('@ 成员', '@ Member')}</option>
          {members.map(m => (
            <option key={m.userId} value={m.userId}>
              {m.email}
            </option>
          ))}
        </select>
        <button type="button" disabled={!ready || !message.trim()} onClick={() => void send()}>
          {msg('留言', 'Comment')}
        </button>
        {canDirect && (
          <>
            <button
              type="button"
              disabled={!ready || shot.status === 'redo'}
              onClick={() => void send('redo')}
            >
              {msg('重做', 'Redo')}
            </button>
            <button
              type="button"
              disabled={!ready || shot.status === 'approved'}
              className="is-primary"
              onClick={() => void send('approved')}
            >
              {msg('通过', 'Approve')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Notes({
  team,
  take,
  ready,
  seek,
}: {
  team: TeamDetail;
  take: Take;
  ready: boolean;
  seek: (ms: number) => void;
}) {
  return (
    <ol className="fo-cut-notes">
      {take.notes.map((note, index) => (
        <li key={index}>
          <button type="button" disabled={!ready} onClick={() => seek(note.at_ms)}>
            {position(note.at_ms)}
          </button>
          <span>
            {nameOf(team, note.author_id)}
            {note.decision && <b data-state={note.decision}>{statusName(note.decision)}</b>}
            <span>
              {note.mention_id && <strong>@{nameOf(team, note.mention_id)} </strong>}
              {note.message}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}
