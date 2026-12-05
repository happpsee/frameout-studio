import { useState } from 'react';
import type { Card, Shot, UpdateProject } from '../../types';
import { CardMedia } from './CardMedia';
import Icon from '../../ui/Icon';
import ExtraTools from './assets/ExtraTools';
import DrawingEditor from './assets/DrawingEditor';
import SharedShelf from './assets/SharedShelf';
import StoryboardPrompt from './assets/StoryboardPrompt';
import { usable } from './assets/shelf';
import { freeSpot, STEP_X } from './canvas-layout';
import { CARD_HEIGHT } from './canvas-camera';
import './assets/assets.css';

type Props = {
  cards: Card[];
  selected: string | null;
  sequence: Shot[];
  onSelect: (card: Card) => void;
  onUpload: () => void;
  onClose: () => void;
  onComposeGrid: (prompt: string) => void;
  importFiles: (files: File[], point?: { x: number; y: number }) => Promise<string[]>;
  update: UpdateProject;
};
export default function AssetLibrary({
  cards,
  selected,
  sequence,
  onSelect,
  onUpload,
  onClose,
  onComposeGrid,
  importFiles,
  update,
}: Props) {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'project' | 'shared'>('project');
  const [editing, setEditing] = useState<{ card?: Card } | null>(null);
  const [notice, setNotice] = useState('');
  const visible = cards.filter(card =>
    card.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const current = cards.find(card => card.id === selected);
  async function importDrawings(files: File[], cols: number, targets: string[]) {
    const source = editing?.card;
    const origin = source ? freeSpot(cards, { x: source.x + STEP_X, y: source.y }) : undefined;
    const ids = await importFiles(files, origin);
    if (!ids.length) throw new Error('图片未导入。');
    update(draft => {
      const taken = draft.cards.filter(c => !ids.includes(c.id));
      for (const [i, id] of ids.entries()) {
        const card = draft.cards.find(c => c.id === id);
        if (!card) continue;
        if (origin)
          Object.assign(
            card,
            freeSpot(taken, {
              x: origin.x + (i % cols) * STEP_X,
              y: origin.y + Math.floor(i / cols) * (CARD_HEIGHT + 30),
            }),
          );
        taken.push(card);
        if (source?.role) card.role = source.role;
        const shot = draft.sequence.find(s => s.id === targets[i]);
        if (shot) shot.cardId = id;
      }
    }, false);
    setNotice(
      targets.length ? '已按顺序回填分镜画面。' : '已将 ' + ids.length + ' 张图片放入画布。',
    );
  }
  return (
    <aside className="fo-assets-panel" aria-label="项目素材">
      <header>
        <h2>
          素材 <span>{cards.length}</span>
        </h2>
        <button
          type="button"
          className="fo-icon-button"
          aria-label="关闭素材面板"
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      <div className="fo-asset-tabs" role="group" aria-label="素材范围">
        <button type="button" aria-pressed={tab === 'project'} onClick={() => setTab('project')}>
          当前项目
        </button>
        <button type="button" aria-pressed={tab === 'shared'} onClick={() => setTab('shared')}>
          本机素材库
        </button>
      </div>
      {tab === 'shared' ? (
        <SharedShelf selected={current} importFiles={importFiles} update={update} />
      ) : (
        <>
          <button type="button" className="fo-library-upload" onClick={onUpload}>
            <Icon name="upload" />
            导入素材
          </button>
          <div className="fo-asset-tools">
            <button type="button" onClick={() => setEditing({})}>
              手绘构图
            </button>
            <button
              type="button"
              disabled={!current || current.kind !== 'image' || !usable(current)}
              onClick={() => setEditing({ card: current })}
            >
              编辑 / 切分选图
            </button>
          </div>
          <ExtraTools cards={cards} importFiles={importFiles} selected={current} />
          <StoryboardPrompt cards={cards} sequence={sequence} onCompose={onComposeGrid} />
          {notice && <p role="status">{notice}</p>}
          {!!cards.length && (
            <input
              type="search"
              aria-label="搜索项目素材"
              placeholder="搜索素材…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          )}
          <div className="fo-library-grid">
            {visible.map(card => (
              <button
                type="button"
                className={selected === card.id ? 'is-selected' : undefined}
                key={card.id}
                aria-label={'定位素材：' + card.name}
                aria-pressed={selected === card.id}
                onClick={() => onSelect(card)}
              >
                <div className="fo-library-thumb">
                  <CardMedia card={card} />
                  <span>{{ image: '图片', video: '视频', audio: '音频' }[card.kind]}</span>
                </div>
                <span>{card.name}</span>
              </button>
            ))}
          </div>
          {!visible.length && (
            <p className="fo-library-empty">
              {cards.length ? '没有找到匹配的素材' : '导入或生成的素材会出现在这里。'}
            </p>
          )}
        </>
      )}
      {editing && (
        <DrawingEditor
          card={editing.card}
          sequence={sequence}
          onSubmit={importDrawings}
          onClose={() => setEditing(null)}
        />
      )}
    </aside>
  );
}
