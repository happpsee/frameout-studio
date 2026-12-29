import { useEffect, useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import { accountSnapshot, subscribeAccount } from '../../shell/settings/account';
import type { Card } from '../../types';
import { listProjects } from '../project/projects';
import { measurements, overLimit, useDeliveryPolicy } from './delivery-policy';
import { deliver, privateFile, privateVideos, type Run, type Slot } from './episodes';

type Props = { path: string; shot: Slot; run: Run };
type Clip = { url: string; file: Blob; ms?: number; invalid?: boolean };
const session = () => accountSnapshot().sessionId;

function useSelection(sessionId: number) {
  const [project, chooseProject] = useState('');
  const [cards, setCards] = useState<Card[]>([]);
  const [selected, choose] = useState<Card>();
  const [error, setError] = useState('');
  const [clip, setClip] = useState<Clip>();
  useEffect(() => {
    if (!project || sessionId !== session()) return;
    let current = true;
    privateVideos(project).then(
      videos => {
        if (!current || sessionId !== session()) return;
        setCards(videos);
        if (!videos.length)
          setError(
            msg(
              '没有可交付的本地视频，请在画布导入或生成视频后保存。',
              'Save a local video on the canvas first.',
            ),
          );
      },
      () => current && setError(msg('无法打开项目', 'Could not open the project.')),
    );
    return () => {
      current = false;
    };
  }, [project, sessionId]);
  useEffect(() => {
    if (!selected || sessionId !== session()) return;
    let current = true;
    let url = '';
    void privateFile(selected)
      .then(file => {
        if (!current || sessionId !== session()) return;
        url = URL.createObjectURL(file);
        setClip({ url, file });
        if (!file.size || !/^video\/(mp4|webm)(;|$)/i.test(file.type))
          setError(msg('请选择 MP4 或 WebM 视频。', 'Choose an MP4 or WebM video.'));
      })
      .catch((e: unknown) => {
        if (current && sessionId === session())
          setError(
            e instanceof Error ? e.message : msg('视频读取失败', 'Could not read the video.'),
          );
      });
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [selected, sessionId]);

  function pick(card?: Card) {
    setClip(undefined);
    setError('');
    choose(card);
  }
  function selectProject(id: string) {
    pick();
    setCards([]);
    chooseProject(id);
  }
  function metadata(source: Clip, player?: HTMLVideoElement) {
    const ms = player && Math.ceil(player.duration * 1000);
    const valid =
      player &&
      player.videoWidth > 0 &&
      player.videoHeight > 0 &&
      ms &&
      Number.isSafeInteger(ms) &&
      ms > 0;
    setClip(current => {
      if (!current || current.url !== source.url || current.invalid) return current;
      return valid ? { ...current, ms } : { ...current, invalid: true, ms: undefined };
    });
  }
  return { project, selectProject, cards, selected, pick, error, clip, metadata };
}

function PolicyNotice({
  state,
  refresh,
  sending,
}: Pick<ReturnType<typeof useDeliveryPolicy>, 'state' | 'refresh'> & { sending: boolean }) {
  if (state === 'loading')
    return <p role="status">{msg('正在读取交付限制…', 'Loading delivery limits…')}</p>;
  if (state === 'failed')
    return (
      <div className="fo-cut-row">
        <small role="alert">
          {msg(
            '无法读取交付限制，请检查网络和团队权限。',
            'Could not load delivery limits. Check your connection and team access.',
          )}
        </small>
        <button type="button" onClick={refresh} disabled={sending}>
          {msg('重试', 'Retry')}
        </button>
      </div>
    );
  const { policy, legacy } = state;
  const limits = measurements(policy.max_bytes, policy.max_duration_ms);
  return (
    <div>
      <div className="fo-cut-row">
        <strong>{msg('交付上限 ' + limits, 'Delivery limits ' + limits)}</strong>
        <button type="button" onClick={refresh} disabled={sending}>
          {msg('刷新限制', 'Refresh limits')}
        </button>
      </div>
      {legacy && (
        <p>{msg('旧版服务使用默认上限。', 'This older server uses the default limits.')}</p>
      )}
      {!policy.enabled && (
        <p role="status">
          {msg(
            '站点已暂停新交付，已交付的视频仍可查看。',
            'New deliveries are paused. Previously delivered videos remain available.',
          )}
        </p>
      )}
    </div>
  );
}

function DeliveryForm({ path, shot, run, sessionId }: Props & { sessionId: number }) {
  const projects = listProjects();
  const { state, refresh, rejected } = useDeliveryPolicy(path, sessionId);
  const policy = typeof state === 'object' ? state.policy : undefined;
  const { project, selectProject, cards, selected, pick, error, clip, metadata } =
    useSelection(sessionId);
  const [sending, setSending] = useState(false);
  const errors = clip ? overLimit(policy, clip.file.size, clip.ms) : [];
  const allowed = policy?.enabled && clip?.ms && !error && !errors.length && !sending;

  async function send() {
    if (!allowed || !clip?.ms || session() !== sessionId) return;
    setSending(true);
    try {
      await run(deliver(path, shot, clip.file, clip.ms).catch(rejected));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fo-cut-delivery">
      <strong>{msg('从我的画布交付', 'Deliver from my canvas')}</strong>
      <p>
        {msg(
          '仅团队成员可查看交付的视频。其他素材、提示词和画布仍然私有。',
          'Only the selected video is shared with this team. Your prompts, other media and canvas stay private.',
        )}
      </p>
      <PolicyNotice state={state} refresh={refresh} sending={sending} />
      <div className="fo-cut-row">
        <select
          aria-label={msg('我的项目', 'My project')}
          value={project}
          disabled={sending}
          onChange={e => selectProject(e.target.value)}
        >
          <option value="">{msg('选择我的项目', 'Select my project')}</option>
          {projects.map(p => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <select
          aria-label={msg('交付视频', 'Video to deliver')}
          disabled={!cards.length || sending}
          value={selected?.id ?? ''}
          onChange={e => pick(cards.find(c => c.id === e.target.value))}
        >
          <option value="">{msg('选择本地视频', 'Select a local video')}</option>
          {cards.map((card, i) => (
            <option key={card.id} value={card.id}>
              {i + 1} · {card.name}
            </option>
          ))}
        </select>
      </div>
      {clip && (
        <>
          <p>
            {msg('当前视频 ', 'Selected video ')}
            {measurements(clip.file.size, clip.ms)}
            {!clip.ms && !clip.invalid && msg(' · 正在读取时长…', ' · Reading duration…')}
          </p>
          <video
            key={clip.url}
            controls
            playsInline
            preload="metadata"
            src={clip.url}
            onLoadedMetadata={e => metadata(clip, e.currentTarget)}
            onError={() => metadata(clip)}
          />
          {clip.invalid && (
            <small role="alert">
              {msg(
                '无法读取视频或时长，请选择有效的 MP4 或 WebM 文件。',
                'Cannot read the video or its duration. Choose a valid MP4 or WebM file.',
              )}
            </small>
          )}
        </>
      )}
      {error && <small role="alert">{error}</small>}
      {errors.map(message => (
        <small key={message} role="alert">
          {message}
        </small>
      ))}
      <button type="button" className="is-primary" disabled={!allowed} onClick={() => void send()}>
        {msg(`交付镜头 ${shot.number} 给团队`, `Deliver shot ${shot.number} to the team`)}
      </button>
    </div>
  );
}

export default function EpisodeDelivery(props: Props) {
  const [openedFor] = useState(session);
  const active = useSyncExternalStore(subscribeAccount, session);
  if (active !== openedFor) return null;
  const { path, shot } = props;
  // Project files and previews belong to one sign-in and one assignment only.
  return (
    <DeliveryForm key={`${path}:${shot.number}:${shot.revision}`} {...props} sessionId={active} />
  );
}
