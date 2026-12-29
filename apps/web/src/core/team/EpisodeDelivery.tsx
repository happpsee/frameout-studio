import { useEffect, useState } from 'react';
import { msg } from '../../i18n';
import type { Card } from '../../types';
import { listProjects } from '../project/projects';
import { deliver, privateFile, privateVideos, type Run, type Slot } from './episodes';

export default function EpisodeDelivery({
  path,
  shot,
  run,
}: {
  path: string;
  shot: Slot;
  run: Run;
}) {
  const projects = listProjects();
  const [project, chooseProject] = useState('');
  const [cards, setCards] = useState<Card[]>([]);
  const [selected, choose] = useState<Card>();
  const [error, setError] = useState('');
  const [clip, setClip] = useState<{ url: string; file: Blob }>();
  const [ms, setMs] = useState(0);
  useEffect(() => {
    if (!project) return;
    let current = true;
    privateVideos(project).then(
      videos => {
        if (!current) return;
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
  }, [project]);
  useEffect(() => {
    if (!selected) return;
    let current = true;
    let url = '';
    privateFile(selected).then(
      file => {
        if (!current) return;
        url = URL.createObjectURL(file);
        setClip({ url, file });
      },
      (e: Error) => current && setError(e.message),
    );
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [selected]);
  function pick(card?: Card) {
    setMs(0);
    setClip(undefined);
    setError('');
    choose(card);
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
      <div className="fo-cut-row">
        <select
          aria-label={msg('我的项目', 'My project')}
          value={project}
          onChange={e => {
            pick();
            setCards([]);
            chooseProject(e.target.value);
          }}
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
          disabled={!cards.length}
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
        <video
          key={clip.url}
          controls
          playsInline
          preload="metadata"
          src={clip.url}
          onLoadedMetadata={e => {
            const duration = Math.round(e.currentTarget.duration * 1000);
            if (duration > 0 && duration <= 900000) setMs(duration);
            else setError(msg('请使用 15 分钟内的视频', 'Use a video of 15 minutes or less.'));
          }}
          onError={() =>
            setError(msg('无法播放，请使用 MP4 或 WebM', 'Cannot play this clip. Use MP4 or WebM.'))
          }
        />
      )}
      {error && <small role="alert">{error}</small>}
      <button
        type="button"
        className="is-primary"
        disabled={!clip || !ms || !!error}
        onClick={() => clip && void run(deliver(path, shot, clip.file, ms))}
      >
        {msg(`交付镜头 ${shot.number} 给团队`, `Deliver shot ${shot.number} to the team`)}
      </button>
    </div>
  );
}
