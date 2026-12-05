import { msg } from '../../i18n';
import { useState } from 'react';
import {
  PRODUCTION_RULES_KEY,
  readStoredValue,
  writeStoredValue,
} from '../project/desktop-storage';
import { uid } from '../project/project';
import RuleExchange from './RuleExchange';
import { MAX_NOTES } from './consistency';
type Rule = { id: string; name: string; text: string };

function readRules(): Rule[] {
  const value: Rule[] = JSON.parse(readStoredValue(PRODUCTION_RULES_KEY) ?? '[]');
  if (
    !Array.isArray(value) ||
    !value.every(
      r =>
        r && typeof r.id === 'string' && typeof r.name === 'string' && typeof r.text === 'string',
    )
  )
    throw Error('制作规范库暂时无法读取');
  return value;
}

export default function ProductionRules({
  text,
  apply,
}: {
  text: string;
  apply: (text: string) => void;
}) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(remove = false) {
    setBusy(true);
    try {
      const current = readRules();
      const id = selected || uid();
      const copy = current.filter(r => r.id !== id);
      if (!remove) {
        if (!name.trim() || !text.trim()) throw Error('请填写规范名称和统一设定');
        if (copy.some(r => r.name === name.trim()))
          throw Error('已有同名规范，请改名或选择已有规范');
        copy.push({ id, name: name.trim(), text: text.trim().slice(0, MAX_NOTES) });
      }
      await writeStoredValue(PRODUCTION_RULES_KEY, JSON.stringify(copy));
      setRules(copy);
      setSelected(remove ? '' : id);
      if (remove) setName('');
      setMessage(
        remove ? '已从本机规范库移除，当前项目仍保留原设定。' : '已保存，可在本机其他项目套用。',
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '规范保存失败');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="fo-template-library"
      onToggle={event => {
        if (event.currentTarget.open) {
          try {
            setRules(readRules());
          } catch {
            setMessage('制作规范库暂时无法读取');
          }
        }
      }}
    >
      <summary>{msg('本机制作规范', 'Local production presets')}</summary>
      <label>
        选择规范
        <select
          value={selected}
          onChange={e => {
            const rule = rules.find(r => r.id === e.target.value);
            setSelected(e.target.value);
            setName(rule?.name ?? '');
            setMessage('');
          }}
        >
          <option value="">新建规范</option>
          {rules.map(rule => (
            <option key={rule.id} value={rule.id}>
              {rule.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        规范名称
        <input maxLength={80} value={name} onChange={e => setName(e.target.value)} />
      </label>
      <div className="fo-template-save">
        {selected && (
          <button
            type="button"
            onClick={() => {
              const rule = rules.find(r => r.id === selected);
              if (rule) {
                apply(rule.text);
                setMessage('已套用到统一设定');
              }
            }}
          >
            {msg('套用到本项目', 'Apply to this project')}
          </button>
        )}
        <button
          type="button"
          disabled={busy || !name.trim() || !text.trim()}
          onClick={() => void save()}
        >
          {selected ? '用当前设定更新' : msg('保存当前设定', 'Save current settings')}
        </button>
        {selected && (
          <button type="button" disabled={busy} onClick={() => void save(true)}>
            移除规范
          </button>
        )}
      </div>
      <RuleExchange
        name={name}
        text={text}
        report={setMessage}
        load={(label, notes) => {
          setSelected('');
          setName(label);
          apply(notes);
        }}
      />
      {message && <small role="status">{message}</small>}
    </details>
  );
}
