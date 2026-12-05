import { msg } from '../../i18n';
import { useRef, useState } from 'react';
import type { Note } from '../../types';
import type { Script } from './book';

export default function SourceEditor({
  script,
  notes,
  onChange,
  onBreak,
  report,
}: {
  script: Script;
  notes: Note[];
  onChange: (patch: Partial<Script>) => void;
  onBreak: () => void;
  report: (message: string) => void;
}) {
  const upload = useRef<HTMLInputElement>(null);
  const [noteId, setNoteId] = useState('');
  const source = notes.find(note => note.id === noteId);
  // Imported text is staged until the author chooses to replace the current draft.
  const [staged, setStaged] = useState<{ name: string; text: string }>();
  return (
    <section className="fo-production-form" aria-label="原稿">
      <label>
        原稿正文
        <textarea
          rows={9}
          value={script.source}
          onChange={e => onChange({ source: e.target.value })}
        />
      </label>
      <div className="fo-production-row">
        <button type="button" onClick={() => upload.current?.click()}>
          导入文本文件
        </button>
        <input
          ref={upload}
          type="file"
          hidden
          accept=".txt,.md,text/plain,text/markdown"
          aria-label="选择原稿文件"
          onChange={async event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            try {
              setStaged({ name: file.name, text: await file.text() });
            } catch {
              report('原稿读取失败，请重新选择文件');
            }
          }}
        />
        {notes.length > 0 && (
          <>
            <label>
              从画布脚本导入
              <select value={noteId} onChange={e => setNoteId(e.target.value)}>
                <option value="">选择脚本卡</option>
                {notes.map(n => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={!source}
              onClick={() => source && setStaged({ name: source.title, text: source.text })}
            >
              读取脚本
            </button>
          </>
        )}
      </div>
      {staged && (
        <div className="fo-production-row" role="status">
          <span>
            {staged.name} · {staged.text.length} 字符
          </span>
          <button
            type="button"
            onClick={() => {
              onChange({ source: staged.text });
              setStaged(undefined);
            }}
          >
            使用这份原稿
          </button>
          <button type="button" onClick={() => setStaged(undefined)}>
            {msg('取消', 'Cancel')}
          </button>
        </div>
      )}
      <label>
        目标单集秒数
        <input
          type="number"
          min={1}
          max={3600}
          value={script.target}
          onChange={e =>
            onChange({ target: Math.max(1, Math.min(3600, Number(e.target.value) || 1)) })
          }
        />
      </label>
      <p>按章节标题、句读和估算朗读时长在本机拆分，分镜可逐条修改。重新拆分前会保存当前分镜稿。</p>
      <button
        type="button"
        className="fo-primary-button"
        disabled={!script.source.trim()}
        onClick={onBreak}
      >
        {script.episodes.length ? '保存旧稿并重新拆分' : '拆成分集与镜头'}
      </button>
    </section>
  );
}
