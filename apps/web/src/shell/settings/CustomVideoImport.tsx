import { useState } from 'react';
import type { CustomVideoManifest } from '@frameout/shared';
import { msg } from '../../i18n';
import { importManifest, readManifest } from './custom-videos';

export default function CustomVideoImport({ onImported }: { onImported: (id: string) => void }) {
  const [pending, setPending] = useState<CustomVideoManifest | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const showError = (caught: unknown) =>
    setError(caught instanceof Error ? caught.message : msg('没能导入清单', 'Could not import'));
  async function choose(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    setError('');
    setPending(null);
    try {
      setPending(await readManifest(file));
    } catch (caught) {
      showError(caught);
    } finally {
      setBusy(false);
    }
  }
  async function accept() {
    if (!pending || busy) return;
    setBusy(true);
    setError('');
    try {
      const video = await importManifest(pending);
      setPending(null);
      onImported(video.id);
    } catch (caught) {
      showError(caught);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="fo-account-import">
      <label>
        <span>{msg('导入视频服务清单（JSON）', 'Import a video service manifest (JSON)')}</span>
        <input
          type="file"
          accept="application/json,.json"
          disabled={busy}
          onChange={event => {
            void choose(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </label>
      {pending && (
        <div
          className="fo-manifest-review"
          role="group"
          aria-label={msg('确认服务地址', 'Confirm service address')}
        >
          <strong>{pending.label}</strong>
          <code>{pending.baseUrl}</code>
          <span>
            {msg(
              '你为此服务填写的凭据仅用于连接这个地址。价格以服务商为准。',
              'Credentials entered for this service are used only for this address. Check your provider for pricing.',
            )}
          </span>
          <div className="fo-account-actions">
            <button type="button" disabled={busy} onClick={() => void accept()}>
              {busy ? msg('正在导入…', 'Importing…') : msg('确认并导入', 'Confirm and import')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError('');
                setPending(null);
              }}
            >
              {msg('取消', 'Cancel')}
            </button>
          </div>
        </div>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
