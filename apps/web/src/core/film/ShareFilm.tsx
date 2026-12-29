import { useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import { accountCall, accountSnapshot, subscribeAccount } from '../../shell/settings/account';
import { SignIn } from '../../shell/settings/AccountSection';
import { ShareActions, type FilmLink } from '../../shell/settings/FilmShares';
import type { Card } from '../../types';
import type { ExportShot } from './export-video';
import './ShareFilm.css';

type Still = { id: string; name: string; src: string };
interface Film {
  blob: Blob;
  title: string;
  shots: ExportShot[];
  cards: Card[];
}

// Only the rendered pixels are shared. Never send filenames, prompts, metadata or source URLs.
async function picture(item: Still) {
  const response = await fetch(item.src, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw Error(msg('图片读取失败', 'Could not read picture'));
  const image = await createImageBitmap(await response.blob());
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw Error(msg('图片处理失败', 'Could not process picture'));
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        blob =>
          blob ? resolve(blob) : reject(Error(msg('图片处理失败', 'Could not process picture'))),
        'image/jpeg',
        0.85,
      ),
    );
  } finally {
    image.close();
  }
}

function Pictures({
  label,
  items,
  selected,
  change,
  max,
}: {
  label: string;
  items: Still[];
  selected: Still[];
  change: (items: Still[]) => void;
  max: number;
}) {
  if (!items.length) return null;
  return (
    <div>
      <span>
        {label} · {selected.length}/{max}
      </span>
      <div className="fo-share-stills">
        {items.map(item => {
          const index = selected.findIndex(chosen => chosen.id === item.id);
          return (
            <button
              key={item.id}
              type="button"
              title={item.name}
              aria-label={item.name}
              aria-pressed={index >= 0}
              disabled={index < 0 && selected.length >= max}
              onClick={() =>
                change(
                  index < 0
                    ? [...selected, item]
                    : selected.filter(chosen => chosen.id !== item.id),
                )
              }
            >
              <img alt="" loading="lazy" referrerPolicy="no-referrer" src={item.src} />
              {index >= 0 && <span>{index + 1}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ShareForm({ blob, title, cards, shots }: Film) {
  const [name, setName] = useState(title.slice(0, 100));
  const [description, setDescription] = useState('');
  const [boards, setBoards] = useState<Still[]>([]);
  const [characters, setCharacters] = useState<Still[]>([]);
  const [link, setLink] = useState<FilmLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const images = cards.filter(card => card.kind === 'image' && card.src && !card.missingMedia);
  const byId = new Map(images.map(card => [card.id, card]));
  const frames = new Map<string, Still>();
  for (const { card } of shots) {
    const still = card.kind === 'image' ? card : byId.get(card.sourceId ?? '');
    if (still?.src) frames.set(still.id, still);
    else if (card.poster) frames.set(card.id, { id: card.id, name: card.name, src: card.poster });
  }
  for (const card of images) if (card.storyboard) frames.set(card.id, card);
  const cast = images.filter(card => card.role === 'character');

  async function upload() {
    setNote('');
    setBusy(true);
    try {
      const owner = accountSnapshot().view?.email;
      const form = new FormData();
      form.append('title', name.trim());
      form.append('description', description.trim());
      form.append('film', blob, 'film.mp4');
      for (const board of boards) form.append('board', await picture(board), 'board.jpg');
      for (const character of characters)
        form.append('character', await picture(character), 'character.jpg');
      if (owner !== accountSnapshot().view?.email)
        throw Error(msg('账号已切换', 'The account changed'));
      setLink(await accountCall<FilmLink>('/shares', { method: 'POST', body: form }));
    } catch (error) {
      setNote(error instanceof Error ? error.message : msg('上传失败', 'Upload failed'));
    } finally {
      setBusy(false);
    }
  }
  if (link)
    return (
      <>
        <ShareActions
          link={link}
          removed={() => {
            setLink(null);
            setNote(msg('已撤回分享', 'Link revoked'));
          }}
        />
        <p>
          {msg(
            '也可在「帧外账号 → 我的成片分享」中撤回。',
            'Manage this link under your account → My film links.',
          )}
        </p>
      </>
    );
  if (blob.size > 250 * 1024 * 1024)
    return (
      <p>
        {msg(
          '成片超过 250 MiB，请降低清晰度后重新导出。',
          'The film exceeds 250 MiB. Export it at a lower resolution.',
        )}
      </p>
    );
  return (
    <fieldset className="fo-share-form" disabled={busy}>
      <label>
        {msg('标题', 'Title')}
        <input value={name} maxLength={100} onChange={event => setName(event.target.value)} />
      </label>
      <label>
        {msg('简介（选填）', 'Description (optional)')}
        <textarea
          rows={2}
          value={description}
          maxLength={1000}
          onChange={event => setDescription(event.target.value)}
        />
      </label>
      <Pictures
        label={msg('附上分镜图（可选）', 'Storyboards (optional)')}
        items={[...frames.values()]}
        selected={boards}
        change={setBoards}
        max={12}
      />
      <Pictures
        label={msg('附上角色图（可选）', 'Characters (optional)')}
        items={cast}
        selected={characters}
        change={setCharacters}
        max={8}
      />
      <p>
        {msg(
          '将上传成片和选中的图片。仅持有链接的人可看，随时可撤回。',
          'Upload the movie and selected pictures. Anyone with the link can view them until you revoke it.',
        )}
      </p>
      {note && <span role="status">{note}</span>}
      <button
        type="button"
        className="fo-primary-button"
        disabled={!name.trim()}
        onClick={() => void upload()}
      >
        {busy ? msg('正在上传…', 'Uploading…') : msg('上传并生成链接', 'Upload and create link')}
      </button>
    </fieldset>
  );
}

export default function ShareFilm(props: Film) {
  const { signedIn, view } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="fo-film-shares fo-film-publish"
      onToggle={e => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary>{msg('分享成片', 'Share film')}</summary>
      {opened &&
        (signedIn && view ? (
          <ShareForm key={view.email} {...props} />
        ) : (
          <div className="fo-account">
            <p>{msg('登录帧外账号后可创建分享链接。', 'Sign in to share your film.')}</p>
            <SignIn />
          </div>
        ))}
    </details>
  );
}
