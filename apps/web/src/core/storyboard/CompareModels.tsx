import { useRef, useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import type { Card } from '../../types';
import {
  accountSnapshot,
  subscribeAccount,
  usesAccount,
  type AccountVideoService,
} from '../../shell/settings/account';
import { visualOrder } from '../canvas/canvas-selection';
import { formatYuan } from '../generation/pricing';
import type { useGeneration } from '../generation/useGeneration';
import { comparisonModels, comparisonRows, eligibleFrame } from './model-comparison';
import './compare-models.css';

interface Props {
  ids: string[];
  cards: Card[];
  generation: ReturnType<typeof useGeneration>;
  busy: boolean;
  settings: () => void;
}

export default function CompareModels({ ids, cards, generation, busy, settings }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [picked, setPicked] = useState<AccountVideoService[]>(['ark', 'dashscope']);
  const [error, setError] = useState('');
  useSyncExternalStore(subscribeAccount, accountSnapshot);
  const frames = visualOrder(cards.filter(card => ids.includes(card.id)));
  if (frames.length < 2 || !frames.every(eligibleFrame)) return null;
  const models = comparisonModels(generation.config, frames);
  const choices = models.filter(model => picked.includes(model.provider));
  const account = usesAccount('video');
  const unavailable = choices.some(model => !model.ready);
  const total = choices.some(item => item.price === null)
    ? null
    : choices.reduce((sum, item) => sum + item.price!, 0);
  const count = frames.length * choices.length;
  const confirm = () => {
    if (!dialog.current?.open || busy || unavailable || total === null) return;
    try {
      const rows = comparisonRows(frames, choices, cards);
      dialog.current.close();
      void generation.compare(rows);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : msg('请检查分镜和模型设置。', 'Check your shots and models.'),
      );
    }
  };
  return (
    <>
      <button
        type="button"
        className="fo-small-button"
        disabled={busy}
        onClick={() => {
          const ready = models.filter(item => item.ready);
          setPicked(
            [...ready, ...models.filter(item => !item.ready)]
              .slice(0, 2)
              .map(item => item.provider),
          );
          setError('');
          dialog.current?.showModal();
        }}
      >
        {msg('多模型对比', 'Compare models')}
      </button>
      <dialog
        className="fo-compare-models"
        aria-label={msg('多模型对比', 'Compare models')}
        ref={dialog}
      >
        <h2>{msg('多模型对比', 'Compare models')}</h2>
        <p>
          {msg(
            `已选 ${frames.length} 个镜头。选择 2 到 3 个视频模型，每个模型同时生成当前镜头的一个版本，再处理下一镜。`,
            `${frames.length} shots selected. Choose two or three video models. For each shot, the models run together before the next shot starts.`,
          )}
        </p>
        <div className="fo-model-choices">
          {models.map(model => {
            const selected = picked.includes(model.provider);
            const durations = model.variants.map(v => v.config.duration);
            return (
              <label key={model.provider} data-active={selected}>
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={!selected && picked.length >= 3}
                  onChange={() => {
                    setError('');
                    setPicked(
                      selected
                        ? picked.filter(p => p !== model.provider)
                        : [...picked, model.provider],
                    );
                  }}
                />
                <span>
                  <strong>{model.name}</strong>
                  <small>
                    {model.resolution} · {durations.join(' / ')} {msg('秒', 's')}
                    {!model.ready &&
                      (account
                        ? msg(' · 未登录', ' · Sign in')
                        : msg(' · 未配置密钥', ' · Key missing'))}
                  </small>
                </span>
                <strong>{model.price === null ? '—' : formatYuan(model.price)}</strong>
              </label>
            );
          })}
        </div>
        <p>
          {msg(
            '成片中可切换同一镜头的版本，其余版本保留在画布上。每个版本单独计费，实际费用以账单为准。',
            'Switch takes in the cut. Other versions remain on the canvas. Each clip is billed separately. Check the final charge on your bill.',
          )}
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="fo-compare-total">
          <span>
            {account
              ? generation.config.teamBilling
                ? msg('团队钱包', 'Team wallet')
                : msg('帧外账号余额', 'FRAMEOUT balance')
              : msg('自有密钥', 'Your API keys')}{' '}
            · {msg(`${count} 条视频`, `${count} clips`)}
          </span>
          <strong>
            {total === null
              ? msg('价格未知', 'Price unavailable')
              : msg('预计合计 ', 'Estimated total ') + formatYuan(total)}
          </strong>
        </div>
        <footer>
          {unavailable && (
            <button
              type="button"
              onClick={() => {
                dialog.current?.close();
                settings();
              }}
            >
              {msg('API 设置', 'API settings')}
            </button>
          )}
          <button type="button" onClick={() => dialog.current?.close()}>
            {msg('取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="fo-primary-button"
            disabled={busy || choices.length < 2 || unavailable || total === null}
            onClick={confirm}
          >
            {msg('付费生成并对比', 'Generate paid comparisons')}
          </button>
        </footer>
      </dialog>
    </>
  );
}
