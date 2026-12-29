import { msg } from '../../../i18n';
import { useState } from 'react';
import type { Card, Shot } from '../../../types';

export function boardPrompt(text: string, cols: number, requestedRows?: number) {
  const shots = text
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
  if (!shots.length) throw new Error('至少填写一个分镜。');
  if (!Number.isInteger(cols) || cols < 1 || cols > 8 || shots.length > cols * 8)
    throw new Error('每边最多 8 格，请调整列数或减少镜头。');
  const rows = requestedRows ?? Math.ceil(shots.length / cols);
  if (!Number.isInteger(rows) || rows < 1 || rows > 8 || rows * cols < shots.length)
    throw new Error('宫格数量不足或行数无效。');
  const cells = Array.from(
    { length: rows * cols },
    (_, i) =>
      '第 ' +
      (Math.floor(i / cols) + 1) +
      ' 行第 ' +
      ((i % cols) + 1) +
      ' 列：' +
      (shots[i] ?? '留白'),
  );
  const prompt =
    '制作一张 ' +
    rows +
    ' 行 × ' +
    cols +
    ' 列的电影分镜故事板。每格等宽等高，边缘对齐，无边框、无字幕或编号。角色、服装与光线保持连贯。按从左到右、从上到下的顺序绘制。\n' +
    cells.join('\n');
  if (prompt.length > 4000) throw new Error('整板提示词超过 4000 字，请缩短分镜描述。');
  return prompt;
}
export default function StoryboardPrompt({
  cards,
  sequence,
  onCompose,
}: {
  cards: Card[];
  sequence: Shot[];
  onCompose: (prompt: string) => void;
}) {
  const [text, setText] = useState('');
  const [cols, setCols] = useState(2);
  const [error, setError] = useState('');
  function fromFilm() {
    setText(
      sequence
        .map(shot => cards.find(c => c.id === shot.cardId))
        .filter(c => !!c)
        .map(card => (card.prompt || card.name).replace(/\s+/g, ' '))
        .join('\n'),
    );
    setError('');
  }
  return (
    <details className="fo-board-form">
      <summary>{msg('创作宫格故事板', 'Create a storyboard grid')}</summary>
      <form
        onSubmit={e => {
          e.preventDefault();
          try {
            onCompose(boardPrompt(text, cols));
          } catch (err) {
            setError(err instanceof Error ? err.message : '请检查分镜描述。');
          }
        }}
      >
        <label>
          每行一个分镜
          <textarea value={text} rows={4} onChange={e => setText(e.target.value)} />
        </label>
        {!!sequence.length && (
          <button type="button" onClick={fromFilm}>
            使用成片镜头
          </button>
        )}
        <label>
          宫格列数
          <input
            type="number"
            min={1}
            max={8}
            value={cols}
            onChange={e => setCols(e.currentTarget.valueAsNumber || 1)}
          />
        </label>
        <button type="submit" className="fo-library-upload" disabled={!text.trim()}>
          填入图片生成提示词
        </button>
        {error && <span role="alert">{error}</span>}
      </form>
    </details>
  );
}
