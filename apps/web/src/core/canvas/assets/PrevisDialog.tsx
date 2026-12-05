import { msg } from '../../../i18n';
import { useEffect, useRef, useState } from 'react';
import ArchiveDialog from '../../project/ArchiveDialog';
import { defaultStage, renderStage, type Stage } from './previs';

type Setting = [keyof Stage, string, number, number, number, string];
const cameraSettings: Setting[] = [
  ['angle', '环绕角度', -180, 180, 1, '°'],
  ['height', '机位高度', 0.25, 4, 0.05, ' m'],
  ['distance', '机位距离', 2.5, 12, 0.1, ' m'],
  ['lens', '焦距', 18, 100, 1, ' mm'],
];
const subjectSettings: Setting[] = [
  ['ax', '橙色人物 · 左右', -3, 3, 0.05, ' m'],
  ['az', '橙色人物 · 前后', -3, 3, 0.05, ' m'],
  ['bx', '蓝色人物 · 左右', -3, 3, 0.05, ' m'],
  ['bz', '蓝色人物 · 前后', -3, 3, 0.05, ' m'],
];
export default function PrevisDialog({
  onClose,
  importFiles,
}: {
  onClose: () => void;
  importFiles: (files: File[]) => Promise<string[]>;
}) {
  const [stage, setStage] = useState<Stage>(defaultStage);
  const [portrait, setPortrait] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) renderStage(ctx, stage);
  }, [stage, portrait]);
  async function save() {
    if (!canvas.current) return;
    setBusy(true);
    setError('');
    try {
      const target = canvas.current;
      const png = await new Promise<Blob>((resolve, reject) =>
        target.toBlob(
          blob => (blob ? resolve(blob) : reject(new Error('画面导出失败。'))),
          'image/png',
        ),
      );
      const ids = await importFiles([
        new File([png], '机位预演 · ' + stage.lens + 'mm.png', { type: 'image/png' }),
      ]);
      if (!ids.length) throw new Error('机位参考图未导入。');
      onClose();
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : '机位参考图保存失败。');
    }
  }
  function controls(settings: Setting[]) {
    return settings.map(([key, label, min, max, step, unit]) => (
      <label key={key}>
        <span>
          {label}
          <output>
            {stage[key]}
            {unit}
          </output>
        </span>
        <input
          aria-label={label}
          type="range"
          min={min}
          max={max}
          step={step}
          value={stage[key]}
          onChange={e => setStage({ ...stage, [key]: Number(e.target.value) })}
        />
      </label>
    ));
  }
  return (
    <ArchiveDialog title={msg('机位预演', 'Camera previs')} busy={busy} onClose={onClose}>
      <div className="fo-previs">
        <div className="fo-previs-screen">
          <canvas
            aria-label="机位取景"
            ref={canvas}
            width={portrait ? 720 : 1280}
            height={portrait ? 1280 : 720}
          />
        </div>
        <div className="fo-previs-controls">
          <fieldset disabled={busy}>
            <legend>摄影机</legend>
            {controls(cameraSettings)}
          </fieldset>
          <fieldset disabled={busy}>
            <legend>主体站位</legend>
            {controls(subjectSettings)}
          </fieldset>
        </div>
        <footer>
          <label>
            {msg('画幅', 'Aspect ratio')}
            <select
              disabled={busy}
              value={portrait ? 'portrait' : 'wide'}
              onChange={e => setPortrait(e.target.value === 'portrait')}
            >
              <option value="wide">16:9</option>
              <option value="portrait">9:16</option>
            </select>
          </label>
          <button
            type="button"
            disabled={busy}
            className="fo-library-upload"
            onClick={() => void save()}
          >
            保存机位参考图
          </button>
        </footer>
        {error && <p role="alert">{error}</p>}
      </div>
    </ArchiveDialog>
  );
}
