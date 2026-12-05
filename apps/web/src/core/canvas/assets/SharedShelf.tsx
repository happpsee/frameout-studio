import { useEffect, useRef, useState } from 'react';
import { getMedia } from '../../project/media-store';
import type { Card, UpdateProject } from '../../../types';
import {
  categories,
  categoryFor,
  forgetAsset,
  readShelf,
  saveAsset,
  shelfFile,
  shelfRole,
  SHELF_KEY,
  usable,
  type Category,
  type ShelfAsset,
} from './shelf';

type Props = {
  selected?: Card;
  importFiles: (files: File[]) => Promise<string[]>;
  update: UpdateProject;
};
const kindNames = { image: '图片', audio: '音频', video: '视频' };
function ShelfThumb({ asset }: { asset: ShelfAsset }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (asset.kind === 'audio' || !ref.current) return;
    let live = true;
    let src = '';
    const load = async () => {
      const blob = await getMedia(asset.mediaId).catch(() => null);
      if (live && blob) {
        src = URL.createObjectURL(blob);
        setUrl(src);
      }
    };
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) {
              observer?.disconnect();
              void load();
            }
          });
    if (observer) observer.observe(ref.current);
    else void load();
    return () => {
      observer?.disconnect();
      live = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [asset.kind, asset.mediaId]);
  return (
    <span ref={ref} className="fo-shelf-thumb">
      {url ? (
        asset.kind === 'video' ? (
          <video src={url} muted preload="metadata" />
        ) : (
          <img src={url} alt="" loading="lazy" />
        )
      ) : (
        kindNames[asset.kind]
      )}
    </span>
  );
}
function BookmarkForm({
  card,
  busy,
  save,
}: {
  card: Card;
  busy: boolean;
  save: (name: string, category: Category) => void;
}) {
  const [name, setName] = useState(card.name);
  const [category, setCategory] = useState<Category>(categoryFor(card));
  return (
    <details>
      <summary>收藏选中的素材</summary>
      <form
        onSubmit={e => {
          e.preventDefault();
          save(name, category);
        }}
      >
        <label>
          素材名称
          <input value={name} onChange={e => setName(e.target.value)} required maxLength={100} />
        </label>
        <label>
          分类
          <select
            aria-label="分类"
            value={category}
            onChange={e => setCategory(e.target.value as Category)}
          >
            {categories.map(c => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <button disabled={busy || !name.trim()} className="fo-library-upload" type="submit">
          保存到本机素材库
        </button>
      </form>
    </details>
  );
}
export default function SharedShelf({ selected, importFiles, update }: Props) {
  const [items, setItems] = useState<ShelfAsset[]>([]);
  const [filter, setFilter] = useState<Category | ''>('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const load = () =>
    readShelf().then(setItems, e => setNotice(e instanceof Error ? e.message : '无法读取素材库。'));
  useEffect(() => {
    void load();
    const refresh = (event: StorageEvent) => {
      if (event.key === SHELF_KEY || event.key === null) void load();
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);
  async function run(op: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      setNotice(await op());
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '素材操作失败。');
    } finally {
      setBusy(false);
    }
  }
  async function add(asset: ShelfAsset) {
    const [id] = await importFiles([await shelfFile(asset)]);
    if (!id) throw new Error('素材未导入。');
    update(draft => {
      const card = draft.cards.find(c => c.id === id);
      const role = shelfRole(asset.category);
      if (card && role && card.kind === 'image') card.role = role;
    }, false);
    return '已将「' + asset.name + '」加入画布。';
  }
  const visible = items.filter(
    asset =>
      (!filter || filter === asset.category) &&
      (asset.name + ' ' + asset.category)
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <div className="fo-shared-shelf">
      {selected && usable(selected) && (
        <BookmarkForm
          key={selected.id}
          card={selected}
          busy={busy}
          save={(name, category) => {
            void run(async () => {
              setItems(await saveAsset(selected, name, category));
              return '已收藏「' + name.trim() + '」。';
            });
          }}
        />
      )}
      <input
        aria-label="搜索本机素材"
        type="search"
        value={query}
        placeholder="按名称或分类搜索"
        onChange={e => setQuery(e.target.value)}
      />
      <select
        aria-label="筛选素材分类"
        value={filter}
        onChange={e => setFilter(e.target.value as Category | '')}
      >
        <option value="">全部分类</option>
        {categories.map(c => (
          <option key={c}>{c}</option>
        ))}
      </select>
      {notice && <p role="status">{notice}</p>}
      {!visible.length && (
        <p>
          {items.length ? '没有匹配的素材。' : '选中项目中的素材，可以收藏到这里供其他项目使用。'}
        </p>
      )}
      {visible.map(asset => (
        <div className="fo-shelf-row" key={asset.mediaId}>
          <ShelfThumb asset={asset} />
          <div>
            <strong>{asset.name}</strong>
            <small>
              {asset.category} · {kindNames[asset.kind]}
            </small>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={'加入画布：' + asset.name}
            onClick={() => void run(() => add(asset))}
          >
            加入
          </button>
          <button
            type="button"
            disabled={busy}
            aria-label={'取消收藏：' + asset.name}
            onClick={() => {
              if (window.confirm('从本机素材库移除「' + asset.name + '」？'))
                void run(async () => {
                  setItems(await forgetAsset(asset));
                  return '已取消收藏。';
                });
            }}
          >
            移除
          </button>
        </div>
      ))}
    </div>
  );
}
