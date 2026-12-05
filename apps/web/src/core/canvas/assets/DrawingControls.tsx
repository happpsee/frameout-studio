import type { Shot } from '../../../types';
import type { Tool } from './DrawingSurface';
export const initialOptions = {
  tool: 'pen' as Tool,
  color: '#eb4458',
  size: 0.006,
  words: '',
  rows: 2,
  cols: 2,
  target: '',
};
type Options = typeof initialOptions;
const tools: Record<Tool, string> = {
  pen: '画笔',
  box: '方框',
  text: '文字',
  crop: '裁切',
  grid: '切分宫格',
};

export default function DrawingControls({
  sequence,
  options,
  onChange,
  busy,
  canUndo,
  undo,
}: {
  sequence: Shot[];
  options: Options;
  onChange: (v: Partial<Options>) => void;
  busy: boolean;
  canUndo: boolean;
  undo: () => void;
}) {
  const { tool, color, size, words, rows, cols, target } = options;
  return (
    <>
      <div className="fo-art-tools" role="group" aria-label="图像工具">
        {(Object.keys(tools) as Tool[]).map(id => (
          <button
            type="button"
            key={id}
            aria-pressed={tool === id}
            disabled={busy}
            onClick={() => {
              onChange({ tool: id });
            }}
          >
            {tools[id]}
          </button>
        ))}
        <button type="button" disabled={busy || !canUndo} onClick={undo}>
          撤销一笔
        </button>
      </div>
      <fieldset disabled={busy} className="fo-art-options">
        {tool === 'grid' ? (
          <>
            <label>
              行数
              <input
                type="number"
                min={1}
                max={8}
                value={rows}
                onChange={e => onChange({ rows: e.currentTarget.valueAsNumber || 1 })}
              />
            </label>
            <label>
              列数
              <input
                type="number"
                min={1}
                max={8}
                value={cols}
                onChange={e => onChange({ cols: e.currentTarget.valueAsNumber || 1 })}
              />
            </label>
            <label>
              切分结果
              <select value={target} onChange={e => onChange({ target: e.target.value })}>
                <option value="">按顺序放入画布</option>
                {sequence.map((shot, i) => (
                  <option
                    key={shot.id}
                    disabled={sequence.length - i < rows * cols}
                    value={shot.id}
                  >
                    同时回填第 {i + 1} 镜起的画面
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : tool === 'crop' ? (
          <span>拖出要保留的区域</span>
        ) : (
          <>
            <label>
              颜色
              <input
                type="color"
                value={color}
                onChange={e => onChange({ color: e.target.value })}
              />
            </label>
            <label>
              粗细
              <input
                type="range"
                min={0.002}
                max={0.035}
                step={0.001}
                value={size}
                onChange={e => onChange({ size: Number(e.target.value) })}
              />
            </label>
            {tool === 'text' && (
              <label>
                标注文字
                <input
                  value={words}
                  maxLength={500}
                  placeholder="输入后点击图中位置"
                  onChange={e => onChange({ words: e.target.value })}
                />
              </label>
            )}
          </>
        )}
      </fieldset>
    </>
  );
}
