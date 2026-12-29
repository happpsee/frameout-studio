import DirectionFields from '../storyboard/DirectionFields';
import { msg } from '../../i18n';
import { useState } from 'react';
import { currentCatalog, customVideo, PROVIDERS } from '@frameout/shared';
import type { AIConfig } from '../../types';
import { sourced } from '../../shell/settings/account';
import type { EditBook } from './BriefEditor';
import { blankShot, type BoardShot, type Episode, type Production } from './book';
import { randomId } from '../project/random-id';

/** The nearest length the video's model makes, on whichever service videos run. */
export function modelSeconds(seconds: number, config: AIConfig) {
  const video = sourced(config, 'video');
  const custom =
    video.provider === 'manifest' ? customVideo(currentCatalog(), video.baseUrl) : null;
  const choices = custom?.durations ?? PROVIDERS[video.provider].videoDurations.map(Number);
  return choices.reduce(
    (nearest, v) => (Math.abs(v - seconds) < Math.abs(nearest - seconds) ? v : nearest),
    choices[0] ?? seconds,
  );
}
type Props = {
  book: Production;
  edit: EditBook;
  config: AIConfig;
  busy: boolean;
  hasPlan: boolean;
  onPlan: (shots: BoardShot[], video: boolean, episodeId: string) => void;
};
const FIELDS = [
  ['ambience', '环境声'],
  ['speaker', '说话人'],
  ['dialogue', '对白'],
] as const;
function ShotEditor({
  shot,
  index,
  count,
  products,
  change,
  reorder,
  remove,
  checked,
  toggle,
}: {
  shot: BoardShot;
  index: number;
  count: number;
  products: Production['products'];
  change: (patch: Partial<BoardShot>) => void;
  reorder: (direction: number) => void;
  remove: () => void;
  checked: boolean;
  toggle: () => void;
}) {
  return (
    <fieldset className="fo-board-shot">
      <legend>
        <label>
          <input type="checkbox" checked={checked} onChange={toggle} />
          镜头 {index + 1}
        </label>
      </legend>
      <div className="fo-shot-fields">
        <label>
          {msg('画面描述', 'Description')}
          <textarea
            rows={2}
            value={shot.action}
            onChange={event => change({ action: event.target.value })}
          />
        </label>
        <DirectionFields shot={shot} change={change} />
        {FIELDS.map(([key, label]) => (
          <label key={key}>
            {label}
            {key === 'dialogue' ? (
              <textarea
                rows={2}
                value={shot[key]}
                onChange={e => change({ [key]: e.target.value })}
              />
            ) : (
              <input value={shot[key]} onChange={e => change({ [key]: e.target.value })} />
            )}
          </label>
        ))}
        <DirectionFields shot={shot} change={change} delivery />
        <label>
          计划秒数
          <input
            type="number"
            min={1}
            max={30}
            value={shot.seconds}
            onChange={e =>
              change({ seconds: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })
            }
          />
        </label>
        {!!(products.length || shot.productId) && (
          <label>
            关联商品
            <select value={shot.productId} onChange={e => change({ productId: e.target.value })}>
              <option value="">无</option>
              {shot.productId && !products.some(p => p.id === shot.productId) && (
                <option value={shot.productId}>已移除商品</option>
              )}
              {products.map((p, i) => (
                <option key={p.id} value={p.id}>
                  {p.name || '商品 ' + (i + 1)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="fo-production-row">
        <button type="button" disabled={index === 0} onClick={() => reorder(-1)}>
          上移
        </button>
        <button type="button" disabled={index + 1 === count} onClick={() => reorder(1)}>
          下移
        </button>
        <button type="button" onClick={remove}>
          移除分镜
        </button>
      </div>
    </fieldset>
  );
}

function EpisodeShots({
  ep,
  update,
  book,
  config,
  busy,
  hasPlan,
  onPlan,
}: Omit<Props, 'edit'> & { ep: Episode; update: (edit: (ep: Episode) => void) => void }) {
  const [page, setPage] = useState(0);
  const [omitted, setOmitted] = useState<string[]>([]);
  const [video, setVideo] = useState(false);
  const pages = Math.max(1, Math.ceil(ep.shots.length / 8));
  const activePage = Math.min(pages - 1, page);
  const start = activePage * 8;
  const visible = ep.shots.slice(start, start + 8);
  const picked = visible.filter(s => !omitted.includes(s.id));
  const seconds = ep.shots.reduce((sum, s) => sum + s.seconds, 0);
  return (
    <>
      <label>
        集名
        <input
          value={ep.title}
          onChange={e =>
            update(ep => {
              ep.title = e.target.value;
            })
          }
        />
      </label>
      <p>
        {ep.shots.length} 镜 · 预计 {seconds} {msg('秒', 's')}
        {book.brief && ' · 广告目标 ' + book.adSeconds + ' 秒'}
      </p>
      <div className="fo-production-row">
        <button
          type="button"
          onClick={() => {
            update(v => {
              v.shots.push(blankShot());
            });
            setPage(Math.floor(ep.shots.length / 8));
          }}
        >
          添加分镜
        </button>
        {pages > 1 && (
          <label>
            镜头组
            <select value={activePage} onChange={e => setPage(Number(e.target.value))}>
              {Array.from({ length: pages }, (_, i) => (
                <option key={i} value={i}>
                  镜头 {i * 8 + 1}–{Math.min(ep.shots.length, i * 8 + 8)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {visible.map((s, i) => (
        <ShotEditor
          key={s.id}
          shot={s}
          index={start + i}
          count={ep.shots.length}
          products={book.products}
          checked={!omitted.includes(s.id)}
          toggle={() =>
            setOmitted(ids => (ids.includes(s.id) ? ids.filter(id => id !== s.id) : [...ids, s.id]))
          }
          change={patch => update(v => Object.assign(v.shots[start + i], patch))}
          reorder={delta =>
            update(v => {
              const at = start + i;
              v.shots.splice(at + delta, 0, v.shots.splice(at, 1)[0]);
            })
          }
          remove={() =>
            update(v => {
              v.shots.splice(start + i, 1);
            })
          }
        />
      ))}
      <div className="fo-production-submit">
        <label>
          <input type="checkbox" checked={video} onChange={e => setVideo(e.target.checked)} />
          生图后接着生成视频
        </label>
        {video && picked.length > 0 && (
          <p>
            本组视频按供应商档位生成：
            {picked.map(s => modelSeconds(s.seconds, config) + ' 秒').join('、')}
          </p>
        )}
        <button
          type="button"
          className="fo-primary-button"
          disabled={busy || !picked.length}
          onClick={() => onPlan(picked, video, ep.id)}
        >
          {hasPlan ? '替换并预览' : msg('预览', 'Preview')}所选 {picked.length} 镜计划
        </button>
      </div>
    </>
  );
}

export default function BoardEditor(props: Props) {
  const { book, edit } = props;
  const [episode, setEpisode] = useState('');
  const ep = book.script.episodes.find(e => e.id === episode) ?? book.script.episodes[0];
  return (
    <section className="fo-production-form" aria-label="分镜表">
      <div className="fo-production-row">
        {ep && (
          <label>
            当前分集
            <select value={ep.id} onChange={e => setEpisode(e.target.value)}>
              {book.script.episodes.map((e, i) => (
                <option key={e.id} value={e.id}>
                  {e.title || '第 ' + (i + 1) + ' 集'}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          onClick={() => {
            const id = randomId();
            edit(b => {
              b.script.episodes.push({
                id,
                title: '第 ' + (b.script.episodes.length + 1) + ' 集',
                shots: [blankShot()],
              });
            });
            setEpisode(id);
          }}
        >
          新建分集
        </button>
      </div>
      {ep && (
        <EpisodeShots
          key={ep.id}
          {...props}
          ep={ep}
          update={change =>
            edit(b => {
              const target = b.script.episodes.find(item => item.id === ep.id);
              if (target) change(target);
            })
          }
        />
      )}
    </section>
  );
}
