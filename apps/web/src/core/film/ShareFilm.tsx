import { useEffect, useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import { accountCall, accountSnapshot, subscribeAccount } from '../../shell/settings/account';
import { SignIn } from '../../shell/settings/AccountSection';
import { ShareActions, type FilmLink } from '../../shell/settings/FilmShares';
import type { Card } from '../../types';
import type { ExportShot } from './export-video';
import { MAX_DAYS, MIB, useSharingPolicy } from './sharing-policy';
import './ShareFilm.css';

type Still = { id: string; name: string; src: string };
interface Film {
  blob: Blob;
  title: string;
  shots: ExportShot[];
  cards: Card[];
  onUploading?: (uploading: boolean) => void;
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

function LifetimeField({
  maximum,
  days,
  setDays,
  invalid,
}: {
  maximum: number | null;
  days: string;
  setDays: (value: string) => void;
  invalid: boolean;
}) {
  const limit = maximum ?? MAX_DAYS;
  return (
    <>
      <label>
        {msg('有效期（天）', 'Lifetime (days)')}
        <input
          inputMode="numeric"
          value={days}
          onChange={event => setDays(event.target.value)}
          aria-invalid={invalid}
          aria-describedby="fo-share-days"
          placeholder={maximum ? String(maximum) : msg('长期有效', 'No expiry')}
        />
      </label>
      <p className="fo-share-days" id="fo-share-days" role={invalid ? 'alert' : undefined}>
        {invalid
          ? msg(`请输入 1 到 ${limit} 之间的整数。`, `Enter a whole number from 1 to ${limit}.`)
          : maximum
            ? msg(
                `最长 ${maximum} 天，留空按 ${maximum} 天计算。`,
                `Leave blank for the maximum of ${maximum} ${maximum === 1 ? 'day' : 'days'}.`,
              )
            : msg('留空则长期有效。', 'Leave blank for no expiry.')}
      </p>
    </>
  );
}

function FilmTooLarge({
  extra,
  limit,
  refresh,
}: {
  extra: number;
  limit: number;
  refresh: () => void;
}) {
  const amount =
    extra < 1024
      ? extra + ' B'
      : extra < MIB
        ? Number((extra / 1024).toFixed(2)) + ' KiB'
        : Number((extra / MIB).toFixed(2)) + ' MiB';
  return (
    <div className="fo-share-actions">
      <p role="status">
        {msg(
          `成片上限 ${limit} MiB，已超出 ${amount}。请缩短成片或降低清晰度后重新导出。`,
          `The film exceeds the ${limit} MiB limit by ${amount}. Shorten the film or lower the resolution and export again.`,
        )}
      </p>
      <button type="button" onClick={refresh}>
        {msg('重新检查', 'Check again')}
      </button>
    </div>
  );
}

function availablePictures(cards: Card[], shots: ExportShot[]) {
  const images = cards.filter(card => card.kind === 'image' && card.src && !card.missingMedia);
  const byId = new Map(images.map(card => [card.id, card]));
  const frames = new Map<string, Still>();
  for (const { card } of shots) {
    const still = card.kind === 'image' ? card : byId.get(card.sourceId ?? '');
    if (still?.src) frames.set(still.id, still);
    else if (card.poster) frames.set(card.id, { id: card.id, name: card.name, src: card.poster });
  }
  for (const card of images) if (card.storyboard) frames.set(card.id, card);
  return { frames: [...frames.values()], cast: images.filter(card => card.role === 'character') };
}

function SharingUnavailable({ failed, refresh }: { failed: boolean; refresh: () => void }) {
  return (
    <div className="fo-share-actions">
      <p role="status">
        {failed
          ? msg('无法读取分享设置，请重试。', 'Could not load sharing settings. Please retry.')
          : msg(
              '成片分享暂不可用，仍可下载成片。',
              'Film sharing is unavailable. You can still download the film.',
            )}
      </p>
      <button type="button" onClick={refresh}>
        {msg('重试', 'Retry')}
      </button>
    </div>
  );
}

function ShareForm({ blob, title, cards, shots, onUploading }: Film) {
  const { policy, refresh } = useSharingPolicy();
  const [days, setDays] = useState('');
  const maximum = policy && policy !== 'failed' ? policy.max_days : undefined;
  const limit = maximum ?? MAX_DAYS;
  const invalid =
    maximum !== undefined &&
    !!days &&
    (!/^[0-9]{1,5}$/.test(days) || Number(days) < 1 || Number(days) > limit);
  const [name, setName] = useState(title.slice(0, 100));
  const [description, setDescription] = useState('');
  const [boards, setBoards] = useState<Still[]>([]);
  const [characters, setCharacters] = useState<Still[]>([]);
  const [link, setLink] = useState<FilmLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  // Only the mounted form owns this lock. A late reply after sign-out cannot release a new one.
  useEffect(() => {
    if (!busy || !onUploading) return;
    onUploading(true);
    return () => onUploading(false);
  }, [busy, onUploading]);

  async function upload() {
    setNote('');
    setBusy(true);
    try {
      const session = accountSnapshot().sessionId;
      const form = new FormData();
      form.append('title', name.trim());
      form.append('description', description.trim());
      if (maximum !== undefined && (days || maximum))
        form.append('expires_in_days', days || String(maximum));
      form.append('film', blob, 'film.mp4');
      for (const board of boards) form.append('board', await picture(board), 'board.jpg');
      for (const character of characters)
        form.append('character', await picture(character), 'character.jpg');
      if (session !== accountSnapshot().sessionId)
        throw Error(msg('账号已切换', 'The account changed'));
      setLink(await accountCall<FilmLink>('/shares', { method: 'POST', body: form }));
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'FILM_SHARING_DISABLED' || code === 'SHARING_OFF' || code === 'SHARE_LIFETIME') {
        setNote(
          msg(
            '分享设置已变更，请核对后重新提交。',
            'Sharing settings changed. Check the details before uploading again.',
          ),
        );
        refresh();
      } else if (code === 'SHARE_TOO_LARGE') {
        setNote(
          msg(
            '请检查成片和所选图片的大小后再提交。',
            'Check the film and picture sizes before trying again.',
          ),
        );
        refresh();
      } else setNote(error instanceof Error ? error.message : msg('上传失败', 'Upload failed'));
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
  if (!policy) return <p role="status">{msg('正在检查分享设置…', 'Checking sharing settings…')}</p>;
  if (policy === 'failed' || !policy.enabled)
    return <SharingUnavailable failed={policy === 'failed'} refresh={refresh} />;
  const maxFilm = policy.max_film_bytes / MIB;
  if (blob.size > policy.max_film_bytes)
    return (
      <FilmTooLarge extra={blob.size - policy.max_film_bytes} limit={maxFilm} refresh={refresh} />
    );
  const { frames, cast } = availablePictures(cards, shots);
  return (
    <fieldset className="fo-share-form" disabled={busy}>
      <p>
        {msg(
          `成片上限 ${maxFilm} MiB，每张附图最多 2 MiB。`,
          `Film limit ${maxFilm} MiB · 2 MiB per picture.`,
        )}
      </p>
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
      {maximum !== undefined && (
        <LifetimeField maximum={maximum} days={days} setDays={setDays} invalid={invalid} />
      )}
      <Pictures
        label={msg('附上分镜图（可选）', 'Storyboards (optional)')}
        items={frames}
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
          '将上传成片和选中的图片。任何持有链接的人都能查看，链接可随时撤回。',
          'Only the film and selected pictures will be uploaded. Anyone with the link can view them. You can revoke it at any time.',
        )}
      </p>
      {note && <span role="status">{note}</span>}
      <button
        type="button"
        className="fo-primary-button"
        disabled={!name.trim() || invalid}
        onClick={() => void upload()}
      >
        {busy ? msg('正在上传…', 'Uploading…') : msg('上传并生成链接', 'Upload and create link')}
      </button>
    </fieldset>
  );
}

export default function ShareFilm(props: Film) {
  const { signedIn, view, sessionId } = useSyncExternalStore(subscribeAccount, accountSnapshot);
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
          <ShareForm key={sessionId} {...props} />
        ) : (
          <div className="fo-account">
            <p>{msg('登录帧外账号后可创建分享链接。', 'Sign in to share your film.')}</p>
            <SignIn />
          </div>
        ))}
    </details>
  );
}
