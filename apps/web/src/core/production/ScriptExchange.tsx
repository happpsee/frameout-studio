import { useRef, useState } from 'react';
import { downloadFile } from '../../ui/download-file';
import { cleanScript, type Script, type ScriptVersion } from './book';
import { randomId } from '../project/random-id';

export function readScriptDraft(content: string): ScriptVersion {
  const value = JSON.parse(content);
  if (
    value?.format !== 'frameout-script-v1' ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    typeof value.script?.source !== 'string' ||
    !Array.isArray(value.script.episodes)
  )
    throw Error('请选择帧外导出的剧本稿。');
  const script = cleanScript(value.script);
  if (!script.source.trim() && !script.episodes.length) throw Error('这个文件中没有剧本。');
  return { id: randomId(), name: value.name.trim().slice(0, 80), time: Date.now(), script };
}

export default function ScriptExchange({
  script,
  name,
  open,
}: {
  script: Script;
  name: string;
  open: (draft: ScriptVersion) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState('');
  async function read(file: File) {
    try {
      const draft = readScriptDraft(await file.text());
      open(draft);
      setNotice('已将来稿放入基准稿，可以逐项比较并采用修改。');
    } catch (e) {
      setNotice(
        e instanceof SyntaxError
          ? '无法读取剧本文件。'
          : e instanceof Error
            ? e.message
            : '读取失败',
      );
    }
  }
  function share() {
    const title = name.trim() || '剧本稿';
    const data = { format: 'frameout-script-v1', name: title, script: cleanScript(script) };
    downloadFile(
      new Blob([JSON.stringify(data)], { type: 'application/json' }),
      title + '-剧本.json',
    );
    setNotice('剧本文件已开始下载。对方可以在「剧本版本」里读入。');
  }
  return (
    <div className="fo-production-row">
      <button
        type="button"
        disabled={!script.source.trim() && !script.episodes.length}
        onClick={share}
      >
        导出当前剧本稿
      </button>
      <button type="button" onClick={() => input.current?.click()}>
        读入来稿并对比
      </button>
      <input
        ref={input}
        hidden
        type="file"
        accept=".json"
        aria-label="选择剧本稿"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void read(file);
        }}
      />
      {notice && <small role="status">{notice}</small>}
    </div>
  );
}
