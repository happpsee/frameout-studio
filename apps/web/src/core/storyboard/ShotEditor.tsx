import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import DirectionFields from './DirectionFields';
import { cleanStoryboard, type StoryboardShot } from './shot-cards';
import { shotText } from './shot-directions';
import './shot-editor.css';

interface Props {
  name: string;
  description: string;
  shot?: StoryboardShot;
  disabled: boolean;
  onSave: (shot: StoryboardShot, description: string) => void;
}

/** The form keeps a private draft so cancelling never updates the canvas or starts generation. */
function Editor({
  name,
  description,
  shot,
  disabled,
  onSave,
  close,
}: Props & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(description);
  const [draft, setDraft] = useState<StoryboardShot>(
    () =>
      shot ?? {
        seconds: 5,
        framing: '',
        motion: '',
        dialogue: '',
      },
  );
  const [target, setTarget] = useState<'image' | 'video'>('image');
  const change = (patch: Partial<StoryboardShot>) =>
    setDraft(current => ({ ...current, ...patch }));
  const preview = shotText(text, draft, target);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={msg('镜头设置', 'Shot settings')}
      className="fo-shot-editor nodrag nopan nowheel"
      onCancel={close}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
          event.preventDefault();
      }}
    >
      <header>
        <h2>{name}</h2>
        <label>
          <input
            type="checkbox"
            checked={Boolean(draft.manual)}
            onChange={event => change({ manual: event.target.checked })}
          />
          {msg('只用手写提示词', 'Use prompt only')}
        </label>
      </header>
      <div className="fo-shot-editor-body">
        <label>
          {msg('画面描述', 'Description')}
          <textarea
            rows={2}
            maxLength={4000}
            value={text}
            onChange={event => setText(event.target.value)}
          />
        </label>
        <fieldset disabled={draft.manual}>
          <legend>{msg('画面与声音', 'Picture and sound')}</legend>
          <div className="fo-direction-grid">
            <DirectionFields shot={draft} change={change} />
          </div>
          <label>
            {msg('台词', 'Dialogue')}
            <textarea
              rows={2}
              maxLength={300}
              value={draft.dialogue}
              placeholder={msg('说话人：台词', 'Speaker: line')}
              onChange={event => change({ dialogue: event.target.value })}
            />
          </label>
          <div className="fo-direction-grid fo-delivery-grid">
            <DirectionFields shot={draft} change={change} delivery />
          </div>
        </fieldset>
        <div className="fo-shot-preview">
          <div>
            {(['image', 'video'] as const).map(mode => (
              <button
                type="button"
                key={mode}
                aria-pressed={target === mode}
                onClick={() => setTarget(mode)}
              >
                {mode === 'image'
                  ? msg('生图提示词', 'Image prompt')
                  : msg('视频提示词', 'Video prompt')}
              </button>
            ))}
          </div>
          <p>
            {preview ||
              msg(
                '填写描述或选择镜头参数后可预览。',
                'Enter a description or choose settings to preview.',
              )}
          </p>
        </div>
      </div>
      <footer>
        <label>
          {msg('计划秒数', 'Seconds')}
          <input
            type="number"
            min={1}
            max={30}
            step={1}
            value={draft.seconds}
            onChange={event =>
              change({
                seconds: Math.min(30, Math.max(1, Math.round(Number(event.target.value) || 1))),
              })
            }
          />
        </label>
        <button type="button" onClick={close}>
          {msg('取消', 'Cancel')}
        </button>
        <button
          type="button"
          className="fo-primary-button"
          disabled={disabled}
          onClick={() => {
            onSave(cleanStoryboard(draft)!, text.trim());
            close();
          }}
        >
          {msg('保存镜头', 'Save shot')}
        </button>
      </footer>
    </dialog>
  );
}

export default function ShotEditor(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="fo-edit-shot"
        type="button"
        disabled={props.disabled}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        <span>{msg('镜头设置', 'Shot settings')}</span>
        <span>
          {props.shot?.manual
            ? msg('手写', 'Manual')
            : [props.shot?.framing, props.shot?.angle, props.shot?.motion]
                .filter(Boolean)
                .join(' · ')}
        </span>
        <span aria-hidden="true">↗</span>
      </button>
      {open && <Editor {...props} close={() => setOpen(false)} />}
    </>
  );
}
