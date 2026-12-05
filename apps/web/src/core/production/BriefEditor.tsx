import { readyMedia } from '../generation/workflow-inputs';
import type { Card } from '../../types';
import { randomId } from '../project/random-id';
import type { Production } from './book';

export type EditBook = (edit: (book: Production) => void) => void;
export default function BriefEditor({
  book,
  cards,
  edit,
}: {
  book: Production;
  cards: Card[];
  edit: EditBook;
}) {
  return (
    <section className="fo-production-form" aria-label="广告资料">
      <label>
        广告简报
        <textarea
          rows={3}
          value={book.brief}
          placeholder="受众、卖点、品牌要求"
          onChange={e =>
            edit(b => {
              b.brief = e.target.value;
            })
          }
        />
      </label>
      <label>
        目标成片秒数
        <input
          type="number"
          min={1}
          max={3600}
          value={book.adSeconds}
          onChange={e =>
            edit(b => {
              b.adSeconds = Math.max(1, Math.min(3600, Number(e.target.value) || 1));
            })
          }
        />
      </label>
      {book.products.map((product, i) => (
        <fieldset key={product.id}>
          <legend>商品 {i + 1}</legend>
          <label>
            商品名
            <input
              value={product.name}
              onChange={e =>
                edit(b => {
                  b.products[i].name = e.target.value;
                })
              }
            />
          </label>
          <label>
            商品资料
            <textarea
              rows={2}
              value={product.description}
              onChange={e =>
                edit(b => {
                  b.products[i].description = e.target.value;
                })
              }
            />
          </label>
          <label>
            商品参考图
            <select
              value={product.imageId}
              onChange={e =>
                edit(b => {
                  b.products[i].imageId = e.target.value;
                })
              }
            >
              <option value="">仅使用文字资料</option>
              {product.imageId &&
                !cards.some(
                  c => c.id === product.imageId && c.kind === 'image' && readyMedia(c),
                ) && <option value={product.imageId}>原参考图不可用</option>}
              {cards
                .filter(c => c.kind === 'image' && readyMedia(c))
                .map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          <button
            type="button"
            disabled={book.script.episodes.some(ep =>
              ep.shots.some(s => s.productId === product.id),
            )}
            title="已绑定到分镜的商品须先从分镜解绑"
            onClick={() =>
              edit(b => {
                b.products.splice(i, 1);
              })
            }
          >
            移除商品
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        onClick={() =>
          edit(b => {
            b.products.push({ id: randomId(), name: '', description: '', imageId: '' });
          })
        }
      >
        添加商品
      </button>
    </section>
  );
}
