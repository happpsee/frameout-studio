// "AI 生成设定图" for one look of an asset, with what it costs; used on the cast strip and on the
// world page. The picture lands in the look by itself, so nothing else needs to happen after.
import { useState } from 'react';
import { msg } from '../../i18n';
import type { AIConfig } from '../../types';
import Icon from '../../ui/Icon';
import { formatYuan, quote } from '../generation/pricing';
import { displayProviderError } from '../generation/provider-error-text';
import { generateSheet, useSheetPaymentCheck } from './sheet-ai';
import { sourced } from '../../shell/settings/account';
import { librarySnapshot, type AssetLook, type WorldAsset } from './world-library';
import './cast.css';

export default function SheetButton(props: {
  asset: WorldAsset;
  look: AssetLook;
  config: AIConfig;
  model: string;
  /** Short: an icon and the price, for the cast strip. */
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const checkPayment = useSheetPaymentCheck();
  const price = quote(props.config, 'image', 0);
  const ready = Boolean(sourced(props.config, 'image').key);
  const label = props.look.images.length
    ? msg('AI 重画设定图', 'Redraw the sheet with AI')
    : msg('AI 生成设定图', 'Draw the sheet with AI');
  async function draw() {
    const library = librarySnapshot();
    if (!library) return;
    setBusy(true);
    setError('');
    try {
      await generateSheet({ ...props, library, checkPayment });
    } catch (caught) {
      setError(
        displayProviderError(caught instanceof Error ? caught.message : msg('没画出来', 'Failed')),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className={`fo-sheet-button${props.compact ? ' is-compact' : ''}`}>
      <button
        type="button"
        disabled={busy || !ready}
        title={
          ready
            ? msg(
                `导演按描述写好设定图的提示词，再画出来${price !== null ? `，约 ${formatYuan(price)}` : ''}`,
                'The director writes the sheet from the description, then it is drawn',
              )
            : msg(
                '先连接生成服务，并在设置里记住 Key',
                'Connect a provider and remember its key first',
              )
        }
        aria-label={`${label} · ${props.asset.name}`}
        onClick={() => void draw()}
      >
        <Icon name="sparkles" />
        {busy ? msg('正在画…', 'Drawing…') : props.compact ? '' : label}
        {!busy && price !== null && <small>≈{formatYuan(price)}</small>}
      </button>
      {error && (
        <small className="fo-sheet-error" role="alert">
          {error}
        </small>
      )}
    </span>
  );
}
