import { msg } from '../../../i18n';
import { useRef, useState, useEffect } from 'react';
import ArchiveDialog from '../../project/ArchiveDialog';
import { filterEagle, indexEagle, type EagleAsset } from './eagle';
function Preview({ asset }: { asset: EagleAsset }) {
  const [url, setUrl] = useState('');
  const file = asset.thumbnail ?? (asset.type.startsWith('image/') ? asset.file : undefined);
  useEffect(() => {
    if (!file) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return (
    <span className="fo-shelf-thumb">
      {url ? (
        <img src={url} alt="" loading="lazy" />
      ) : asset.type.startsWith('video/') ? (
        msg('视频', 'Video')
      ) : (
        msg('音频', 'Audio')
      )}
    </span>
  );
}
export default function EaglePicker({
  onClose,
  importFiles,
}: {
  onClose: () => void;
  importFiles: (files: File[]) => Promise<string[]>;
}) {
  const [items, setItems] = useState<EagleAsset[]>([]);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(50);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement | null>(null);
  const matches = filterEagle(items, query);
  async function selectLibrary(files: File[]) {
    setBusy(true);
    setNotice('正在读取素材目录…');
    try {
      const next = await indexEagle(files);
      setItems(next);
      setQuery('');
      setLimit(50);
      setNotice('已找到 ' + next.length + ' 项可导入的素材。');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '素材库无法读取。');
    } finally {
      setBusy(false);
    }
  }
  async function take(asset: EagleAsset) {
    setBusy(true);
    setNotice('');
    try {
      const ext = asset.file.name.split('.').at(-1);
      const ids = await importFiles([
        new File([asset.file], asset.name + '.' + ext, { type: asset.type }),
      ]);
      if (!ids.length) throw new Error('原件未导入。');
      setNotice('已将「' + asset.name + '」放入画布。');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '素材导入失败。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <ArchiveDialog title={msg('Eagle 素材库', 'Eagle library')} busy={busy} onClose={onClose}>
      <div className="fo-eagle-picker">
        <p>选择本机的 .library 文件夹，然后按名称、标签或文件夹搜索原件。</p>
        <button
          type="button"
          className="fo-library-upload"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          选择 Eagle 库文件夹
        </button>
        <input
          type="file"
          aria-label="Eagle 库文件夹"
          hidden
          multiple
          ref={el => {
            input.current = el;
            el?.setAttribute('webkitdirectory', '');
          }}
          onChange={e => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) void selectLibrary(files);
          }}
        />
        {!!items.length && (
          <input
            type="search"
            aria-label="搜索 Eagle 素材"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setLimit(50);
            }}
            placeholder="名称、标签或文件夹"
          />
        )}
        {notice && <p role="status">{notice}</p>}
        <div className="fo-eagle-results">
          {matches.slice(0, limit).map(asset => (
            <div className="fo-eagle-row" key={asset.id}>
              <Preview asset={asset} />
              <div>
                <strong>{asset.name}</strong>
                <small>
                  {[asset.file.name.split('.').at(-1), ...asset.folders, ...asset.tags].join(' · ')}
                </small>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void take(asset)}
                aria-label={'导入 Eagle 素材：' + asset.name}
              >
                加入画布
              </button>
            </div>
          ))}
        </div>
        {!!items.length && !matches.length && <p>没有匹配的素材。</p>}
        {matches.length > limit && (
          <button type="button" onClick={() => setLimit(limit + 50)}>
            显示更多
          </button>
        )}
      </div>
    </ArchiveDialog>
  );
}
