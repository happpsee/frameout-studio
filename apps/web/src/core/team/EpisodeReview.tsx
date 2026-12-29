import { useEffect, useRef, useState } from 'react';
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
};

export default function EpisodeReview(props: Props) {
  const [version, select] = useState(() =>
    Math.max(
      0,
      props.shot.takes.findIndex(t => t.version === props.target?.version),
    ),
  );
  const { shot } = props;
  const take = shot.takes[props.playing ? 0 : version];
  if (!take) return null;
  return (
    <div className="fo-cut-review">
      <div className="fo-cut-row">
        <select
          aria-label={msg('交付版本', 'Version')}
          disabled={props.playing}
          value={props.playing ? 0 : version}
          onChange={e => select(Number(e.target.value))}
        >
          {shot.takes.map((item, index) => (
            <option key={item.id} value={index}>
              {msg('第 ' + item.version + ' 版', 'v' + item.version)} ·{' '}
              {nameOf(props.team, item.author_id)}
            </option>
          ))}
        </select>
        <span>{time(take.duration_ms)}</span>
      </div>
      <ReviewPlayer key={take.id} {...props} take={take} latest={props.playing || version === 0} />
    </div>
  );
}

function ReviewPlayer({
  team,
  shot,
  path,
  run,
  next,
  playing,
  canDirect,
  canComment = true,
  viewers,
  target,
  take,
  latest,
}: Props & { take: Take; latest: boolean }) {
  const { url, error, setError } = useClip(team.id, take.id);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    if (playing && latest) void video.play().catch(() => {});
    else video.pause();
  }, [playing, latest]);
  const [at, setAt] = useState(0);
  const [message, setMessage] = useState('');
  const [mention, setMention] = useState('');

  const [ready, setReady] = useState(false);
  async function send(decision?: Decision) {
    const video = player.current;
    if (!video) return;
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
      setMessage('');
      setMention('');
    }
  }
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {url ? (
        <video
          src={url}
          ref={player}
          controls
          playsInline
          onLoadedMetadata={e => {
            setReady(true);
            if (!playing && target?.version === take.version && target.at_ms !== null)
              e.currentTarget.currentTime = target.at_ms / 1000;
          }}
          onTimeUpdate={e => setAt(Math.round(e.currentTarget.currentTime * 1000))}
          onError={() => setError(msg('无法播放这个版本', 'Unable to play this version.'))}
          onEnded={latest && playing ? next : undefined}
          autoPlay={latest && playing}
        />
      ) : (
        !error && <p role="status">{msg('载入镜头…', 'Loading shot…')}</p>
      )}
      {latest && canComment && (
        <div className="fo-cut-opinion">
          <textarea
            rows={2}
            maxLength={1000}
            aria-label={msg('审片意见', 'Review note')}
            placeholder={msg('在当前时间点留言…', 'Leave a note at the current time…')}
            value={message}
            onChange={e => setMessage(e.target.value)}
            onFocus={() => player.current?.pause()}
          />
          <div className="fo-cut-row">
            <time>{time(at)}</time>
            <select
              aria-label={msg('提及成员', 'Mention member')}
              value={mention}
              onChange={e => setMention(e.target.value)}
            >
              <option value="">{msg('@ 成员', '@ Member')}</option>
              {team.members
                .filter(m => !viewers || viewers.includes(m.userId))
                .map(m => (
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
                  className="is-primary"
                  disabled={!ready || shot.status === 'approved'}
                  onClick={() => void send('approved')}
                >
                  {msg('通过', 'Approve')}
                </button>
              </>
            )}
          </div>
        </div>
      )}
      <ol className="fo-cut-notes">
        {take.notes.map((note, index) => (
          <li key={index}>
            <button
              type="button"
              disabled={!ready}
              onClick={() => {
                if (player.current) {
                  player.current.pause();
                  player.current.currentTime = note.at_ms / 1000;
                }
              }}
            >
              {time(note.at_ms)}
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
    </>
  );
}

function useClip(teamId: string, takeId: string) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    let src = '';
    accountBytes('/teams/' + teamId + '/clips/' + takeId + '/video').then(
      clip => {
        if (!current) return;
        src = URL.createObjectURL(clip);
        setUrl(src);
      },
      (e: Error) => current && setError(e.message),
    );
    return () => {
      current = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [teamId, takeId]);
  return { url, error, setError };
}
