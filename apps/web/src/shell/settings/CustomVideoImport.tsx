// Desktop: adds a video service from a manifest file. The user runs the app's server, so this is
// the same as an operator putting the file in FRAMEOUT_MANIFESTS_DIR.
import { useState } from 'react';
import { msg } from '../../i18n';
import { importManifest } from './custom-videos';

export default function CustomVideoImport({ onImported }: { onImported: (id: string) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const choose = (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError('');
    importManifest(file)
      .then(video => onImported(video.id))
      .catch((caught: unknown) =>
        setError(
          caught instanceof Error ? caught.message : msg('没能导入清单', 'Could not import'),
        ),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="fo-account-import">
      <label>
        <span>
          {busy
            ? msg('正在导入…', 'Importing…')
            : msg('导入视频服务清单（JSON）', 'Import a video service manifest (JSON)')}
        </span>
        <input
          type="file"
          accept="application/json,.json"
          disabled={busy}
          onChange={event => {
            choose(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </label>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
