import { useRef } from 'react';
import { downloadFile } from '../../ui/download-file';
import { MAX_NOTES } from './consistency';

export default function RuleExchange({
  name,
  text,
  load,
  report,
}: {
  name: string;
  text: string;
  load: (name: string, notes: string) => void;
  report: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  async function read(file: File) {
    try {
      const rule = JSON.parse(await file.text());
      if (
        rule?.format !== 'frameout-rule-v1' ||
        typeof rule.name !== 'string' ||
        !rule.name.trim() ||
        rule.name.length > 80 ||
        typeof rule.text !== 'string' ||
        !rule.text.trim() ||
        rule.text.length > MAX_NOTES
      )
        throw Error();
      load(rule.name, rule.text);
      report('已读入，可在统一设定中修改或保存为本机规范。');
    } catch {
      report('请选择帧外导出的制作规范 JSON。');
    }
  }
  function share() {
    const data = { format: 'frameout-rule-v1', name: name.trim(), text: text.trim() };
    downloadFile(
      new Blob([JSON.stringify(data)], { type: 'application/json' }),
      name + '-制作规范.json',
    );
    report('规范文件已开始下载。');
  }
  return (
    <div className="fo-template-save">
      <button type="button" onClick={() => input.current?.click()}>
        读入规范文件
      </button>
      <button type="button" disabled={!name.trim() || !text.trim()} onClick={share}>
        导出当前规范
      </button>
      <input
        hidden
        ref={input}
        type="file"
        accept=".json"
        aria-label="选择制作规范"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void read(file);
        }}
      />
    </div>
  );
}
