import { msg } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { Card, Provider } from '../../types';
import { MAX_NOTES, referenceLimit, supportsReferences } from './consistency';
import Icon from '../../ui/Icon';
import ProductionRules from './ProductionRules';

function referenceNote(provider: Provider) {
  if (provider === 'openai')
    return msg(
      'OpenAI 通过图片编辑接口参照这些图；gpt-image-1.5 会尽量保留人物面部特征。',
      'OpenAI uses these references when editing images. GPT Image 1.5 aims to preserve facial features.',
    );
  if (provider === 'imagineart')
    return msg(
      '使用参考图时请选择 ImagineArt 2.0，最多 3 张。生成前会将图片上传到 ImagineArt。',
      'Choose ImagineArt 2.0 for up to three references. These images are uploaded to ImagineArt before generation.',
    );
  if (provider === 'ark')
    return msg(
      '火山方舟 Seedream 会把这些图作为多图参考。',
      'Volcengine Ark Seedream uses these as reference images.',
    );
  return msg(
    '当前服务不支持参考图，生成时只附加统一设定。',
    'This service supports text instructions only. Shared notes will still apply.',
  );
}

/** Composer entry: what every new shot will share. */
export function ConsistencyBar({
  notes,
  references,
  onOpen,
}: {
  notes: string;
  references: Card[];
  onOpen: () => void;
}) {
  const summary = [
    notes ? msg('已设定', 'Configured') : msg('未设定', 'Not set'),
    references.length ? msg(`参考 ${references.length}`, `References: ${references.length}`) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      className={`fo-consistency-bar${notes || references.length ? ' is-set' : ''}`}
      aria-label={msg(`镜头一致性：${summary}`, `Shot consistency: ${summary}`)}
      onClick={onOpen}
    >
      <Icon name="copy" />
      <span>{msg('一致性', 'Consistency')}</span>
      <span className="fo-consistency-state">{summary}</span>
      {references.map(card => (
        <img key={card.id} src={card.src} alt="" draggable={false} />
      ))}
    </button>
  );
}

export default function ConsistencyDialog({
  notes,
  references,
  provider,
  onSave,
  onRemove,
  onClose,
}: {
  notes: string;
  references: Card[];
  provider: Provider;
  onSave: (notes: string) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(notes);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  // Every way out keeps what was typed.
  const close = () => {
    if (draft.trim() !== notes) onSave(draft.trim());
    onClose();
  };
  return (
    <dialog
      ref={dialog}
      className="fo-consistency-dialog"
      aria-labelledby="fo-consistency-heading"
      onCancel={event => {
        event.preventDefault();
        close();
      }}
    >
      <div className="fo-export-head">
        <div>
          <span className="fo-eyebrow">{msg('前后一致', 'Continuity')}</span>
          <h2 id="fo-consistency-heading">{msg('镜头一致性', 'Shot consistency')}</h2>
        </div>
        <button
          type="button"
          className="fo-icon-button"
          aria-label={msg('关闭镜头一致性', 'Close shot consistency')}
          onClick={close}
        >
          <Icon name="x" />
        </button>
      </div>
      <p className="fo-consistency-intro">
        {msg(
          '让同一个角色、服装和画风，在每个镜头里保持一致。对之后的生成和镜头计划生效。',
          'Keep characters, costumes and style consistent across shots. These settings apply to future generations and shot plans.',
        )}
      </p>
      <label className="fo-consistency-label" htmlFor="fo-consistency-notes">
        {msg('统一设定', 'Shared notes')}
      </label>
      <textarea
        id="fo-consistency-notes"
        className="fo-consistency-notes"
        rows={4}
        maxLength={MAX_NOTES}
        value={draft}
        onChange={event => setDraft(event.target.value)}
        placeholder={msg(
          '例如：女主角，二十岁，黑色短发，红色雨衣；雨夜城市，霓虹冷色，35mm 胶片颗粒',
          'For example: A woman with short black hair in a red raincoat. Cool neon lighting, rainy city streets, 35 mm film grain.',
        )}
      />
      <small className="fo-consistency-hint">
        {msg(
          '附加在每次生成的提示词末尾，图片和视频都会带上。',
          'Included in the prompt for every image and video.',
        )}
      </small>
      <ProductionRules text={draft} apply={setDraft} />
      <div className="fo-consistency-label">
        {msg('参考图', 'Reference images')}{' '}
        <span>
          {references.length} / {referenceLimit(provider)}
        </span>
      </div>
      {references.length ? (
        <ul className="fo-reference-list">
          {references.map(card => (
            <li key={card.id}>
              <img src={card.src} alt="" draggable={false} />
              <span>{card.name}</span>
              <button
                type="button"
                className="fo-tiny-button"
                aria-label={msg(`移除参考图：${card.name}`, `Remove reference image: ${card.name}`)}
                onClick={() => onRemove(card.id)}
              >
                <Icon name="x" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="fo-reference-empty">
          {msg(
            '在画布上选中一张图片，点「设为参考」。',
            'Select an image on the canvas and choose “Set as reference”.',
          )}
        </p>
      )}
      <p className={`fo-export-note${supportsReferences(provider) ? '' : ' is-warning'}`}>
        {referenceNote(provider)}
        {msg(
          '参考图用于生成图片；生成视频时以所选图片为首帧。',
          ' Reference images guide image generation. For video, the selected image becomes the first frame.',
        )}
      </p>
      <div className="fo-export-actions">
        <span />
        <button type="button" className="fo-primary-button" onClick={close}>
          {msg('完成', 'Done')}
          <Icon name="check" />
        </button>
      </div>
    </dialog>
  );
}
