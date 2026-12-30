// The assistant's cast step: the people, props and places of the episode that have no sheet yet,
// drawn one after another so every shot can show them the same. The user may also skip it.
import { useState } from 'react';
import { msg } from '../../i18n';
import type { AIConfig, ProjectState } from '../../types';
import { sourced } from '../../shell/settings/account';
import { formatYuan, quote } from '../generation/pricing';
import { displayProviderError } from '../generation/provider-error-text';
import { castMembers } from '../world/cast';
import { generateSheet, useSheetPaymentCheck } from '../world/sheet-ai';
import { librarySnapshot, type WorldLibrary } from '../world/world-library';

export default function CastSheets(props: {
  project: ProjectState;
  library: WorldLibrary;
  config: AIConfig;
  model: string;
  onSkip: () => void;
}) {
  const [drawing, setDrawing] = useState<{ name: string; at: number; of: number } | null>(null);
  const [error, setError] = useState('');
  const checkPayment = useSheetPaymentCheck();
  const missing = castMembers(props.project.world, props.library).filter(
    member => !member.look.images.length,
  );
  const each = quote(props.config, 'image', 0);
  const ready = Boolean(sourced(props.config, 'image').key);
  async function draw() {
    setError('');
    const todo = missing;
    try {
      for (const [index, { asset, look }] of todo.entries()) {
        setDrawing({ name: asset.name, at: index + 1, of: todo.length });
        const library = librarySnapshot();
        if (!library) break;
        await generateSheet({
          config: props.config,
          model: props.model,
          asset,
          look,
          library,
          checkPayment,
        });
      }
    } catch (caught) {
      setError(displayProviderError(caught instanceof Error ? caught.message : String(caught)));
    } finally {
      setDrawing(null);
    }
  }
  return (
    <div className="fo-assistant-choice">
      <p>
        {msg(
          `${missing.map(member => member.asset.name).join('、')} 还没有设定图。先画好，每个镜头里的样子才一致。`,
          `${missing.map(member => member.asset.name).join(', ')} have no sheet yet.`,
        )}
      </p>
      {drawing !== null ? (
        <p role="status">
          {msg(
            `在画「${drawing.name}」… ${drawing.at}/${drawing.of}`,
            `Drawing ${drawing.at}/${drawing.of}…`,
          )}
        </p>
      ) : (
        <div className="fo-assistant-row">
          <button type="button" onClick={props.onSkip}>
            {msg('先跳过', 'Skip')}
          </button>
          <button
            type="button"
            className="is-primary"
            disabled={!ready}
            onClick={() => void draw()}
          >
            {msg(`画 ${missing.length} 张设定图`, `Draw ${missing.length} sheets`)}
            {each !== null && ` ≈${formatYuan(each * missing.length)}`}
          </button>
        </div>
      )}
      {!ready && <small>{msg('先连接一个生图服务', 'Connect an image provider first')}</small>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
