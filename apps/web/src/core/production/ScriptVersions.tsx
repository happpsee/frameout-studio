import { useState } from 'react';
import type { Production, ScriptVersion } from './book';
import ScriptExchange from './ScriptExchange';
import { compareScripts, type ScriptField } from './review';

export default function ScriptVersions({
  book,
  versions,
  onSave,
  onImport,
  onRestore,
}: {
  book: Production;
  versions: ScriptVersion[];
  onSave: (name: string) => void;
  onImport: (draft: ScriptVersion) => void;
  onRestore: (id: string, field?: ScriptField) => void;
}) {
  const [name, setName] = useState('');
  const [left, setLeft] = useState(versions.at(-1)?.id ?? '');
  const [right, setRight] = useState('');
  const older = versions.find(v => v.id === left);
  const newer = versions.find(v => v.id === right);
  const changes = older
    ? compareScripts(
        older.script,
        newer?.script ?? book.script,
        id => book.products.find(p => p.id === id)?.name || '已移除商品',
      )
    : [];
  const options = versions
    .slice()
    .reverse()
    .map((v, i) => (
      <option key={v.id} value={v.id}>
        {versions.length - i}. {v.name}
      </option>
    ));
  return (
    <section className="fo-production-form">
      <div className="fo-production-row">
        <label>
          版本名
          <input
            value={name}
            maxLength={80}
            onChange={e => setName(e.target.value)}
            placeholder="例如：客户确认稿"
          />
        </label>
        <button
          type="button"
          disabled={!name.trim()}
          onClick={() => {
            onSave(name.trim());
            setName('');
          }}
        >
          保存剧本版本
        </button>
      </div>
      <ScriptExchange
        script={book.script}
        name={name}
        open={draft => {
          const same = versions.find(
            v => v.name === draft.name && JSON.stringify(v.script) === JSON.stringify(draft.script),
          );
          if (!same) onImport(draft);
          setLeft((same ?? draft).id);
          setRight('');
        }}
      />
      {versions.length > 0 && (
        <>
          <div className="fo-production-row">
            <label>
              基准稿
              <select value={older?.id ?? ''} onChange={e => setLeft(e.target.value)}>
                <option value="">选择版本</option>
                {options}
              </select>
            </label>
            <label>
              对比稿
              <select value={newer?.id ?? ''} onChange={e => setRight(e.target.value)}>
                <option value="">当前稿</option>
                {options}
              </select>
            </label>
          </div>
          {older && (
            <>
              <p>{changes.length ? changes.length + ' 处字段差异' : '两稿相同'}</p>
              <ul className="fo-script-diff">
                {changes.map((change, i) => (
                  <li key={i}>
                    <strong>{change.field}</strong>
                    <del>{change.previous || '（空）'}</del>
                    <ins>{change.next || '（空）'}</ins>
                    {!newer && change.location && (
                      <button
                        type="button"
                        aria-label={'恢复' + change.field}
                        onClick={() => onRestore(older.id, change.location)}
                      >
                        恢复此项
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                disabled={!compareScripts(older.script, book.script).length}
                onClick={() => onRestore(older.id)}
              >
                将基准稿恢复到当前剧本
              </button>
            </>
          )}
        </>
      )}
      <p>保留最近八稿。单项修改可撤销。恢复整稿时会先留存当前剧本。</p>
    </section>
  );
}
