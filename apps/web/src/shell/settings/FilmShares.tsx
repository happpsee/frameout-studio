import { useEffect, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall } from './account';
import './FilmShares.css';

export interface FilmLink {
  id: string;
  title: string;
  url: string;
  created_at: string;
}

export function ShareActions({ link, removed }: { link: FilmLink; removed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(link.url);
      setNote(msg('链接已复制', 'Link copied'));
    } catch {
      setNote(msg('请手动复制上方链接', 'Copy the link above manually'));
    }
  }
  async function revoke() {
    setBusy(true);
    try {
      await accountCall('/shares/' + link.id, { method: 'DELETE' });
      removed();
    } catch (error) {
      setNote(error instanceof Error ? error.message : msg('撤回失败', 'Could not revoke'));
      setBusy(false);
    }
  }
  return (
    <div className="fo-share-link">
      <div className="fo-share-link-head">
        <strong>{link.title}</strong>
        <time dateTime={link.created_at}>{new Date(link.created_at).toLocaleDateString()}</time>
      </div>
      {link.url && (
        <a href={link.url} target="_blank" rel="noreferrer">
          {link.url}
        </a>
      )}
      <div className="fo-share-actions">
        {confirm ? (
          <>
            <span>{msg('撤回后，原链接将失效。', 'The link will stop working.')}</span>
            <button type="button" disabled={busy} onClick={() => setConfirm(false)}>
              {msg('取消', 'Cancel')}
            </button>
            <button
              className="fo-share-danger"
              type="button"
              disabled={busy}
              onClick={() => void revoke()}
            >
              {msg('确认撤回', 'Confirm revocation')}
            </button>
          </>
        ) : (
          <>
            {link.url && (
              <button type="button" onClick={() => void copy()}>
                {msg('复制链接', 'Copy link')}
              </button>
            )}
            <button type="button" onClick={() => setConfirm(true)}>
              {msg('撤回分享', 'Revoke link')}
            </button>
          </>
        )}
      </div>
      {note && <span role="status">{note}</span>}
    </div>
  );
}

function MyLinks() {
  const [links, setLinks] = useState<FilmLink[]>([]);
  const [note, setNote] = useState(msg('正在读取…', 'Loading…'));
  useEffect(() => {
    let live = true;
    void accountCall<{ shares: FilmLink[]; enabled: boolean }>('/shares').then(
      data => {
        if (!live) return;
        setLinks(data.shares);
        setNote(
          data.enabled
            ? ''
            : msg('服务器未开启成片分享', 'Film sharing is disabled on this server.'),
        );
      },
      (error: unknown) => {
        if (live)
          setNote(error instanceof Error ? error.message : msg('读取失败', 'Could not load links'));
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <>
      {note && <p role="status">{note}</p>}
      {!note && !links.length && <p>{msg('暂无有效的分享链接', 'No active links')}</p>}
      {links.map(link => (
        <ShareActions
          key={link.id}
          link={link}
          removed={() => setLinks(old => old.filter(item => item.id !== link.id))}
        />
      ))}
    </>
  );
}

export default function FilmShares() {
  const [open, setOpen] = useState(false);
  return (
    <details className="fo-film-shares" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{msg('我的成片分享', 'My film links')}</summary>
      {open && <MyLinks />}
    </details>
  );
}
