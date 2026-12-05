import { msg } from '../../i18n';
import { useEffect, useRef, type RefObject } from 'react';
import { PROVIDERS } from '@frameout/shared';
import type { Card } from '../../types';
import Icon from '../../ui/Icon';
import { readyMedia } from '../generation/workflow-inputs';
import { IMAGE_LIMIT, QUESTION_LIMIT, TURN_LIMIT } from './session';
import { useDirector, type DirectorProps } from './useDirector';
import { CRITIQUE_QUESTION } from './critique';
import RegionNotes from './RegionNotes';
import './director.css';

export default function DirectorDialog(props: DirectorProps) {
  const { cards, note, config, onSettings, onClose } = props;
  const chat = useDirector(props);
  const dialog = useRef<HTMLDialogElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const latest = chat.turns.at(-1)?.id;
  // Braces: newer browsers return a promise from scrollIntoView, which React must not get back.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [latest]);
  const available = cards.filter(c => c.kind === 'image' && readyMedia(c));
  const ready = Boolean(config.key.trim() && chat.model.trim() && chat.question.trim());
  return (
    <dialog
      ref={dialog}
      className="fo-director-dialog"
      aria-labelledby="fo-director-title"
      onCancel={e => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id="fo-director-title">{msg('导演对话', 'Director chat')}</h2>
        <button
          type="button"
          aria-label={msg('关闭导演对话', 'Close director chat')}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      <section className="fo-director-settings">
        <label>
          <span>{PROVIDERS[config.provider].label} · 对话模型或接入点 ID</span>
          <input
            maxLength={256}
            value={chat.model}
            onChange={e => chat.setModel(e.target.value)}
            onBlur={chat.saveModel}
            disabled={chat.pending}
            placeholder="填写账号中已开通的对话模型"
          />
        </label>
        <button type="button" onClick={onSettings} disabled={chat.pending}>
          {msg('API 设置', 'API settings')}
        </button>
      </section>
      {!config.key.trim() && <p role="status">请先在 API 设置中填写供应商的 Key。</p>}
      <DirectorTurns chat={chat} cards={props.project.cards} end={end} />
      <form
        onSubmit={e => {
          e.preventDefault();
          void chat.send();
        }}
      >
        <div className="fo-director-context">
          <span>
            {cards.length || note
              ? '选中素材 · ' +
                [...cards.map(c => c.name), ...(note ? [note.title] : [])].join('、')
              : '尚未选择画布素材'}
          </span>
          {available.length > 0 && (
            <label>
              <input
                type="checkbox"
                checked={chat.attach}
                disabled={chat.pending}
                onChange={e => chat.setAttach(e.target.checked)}
              />
              附上图像（{Math.min(available.length, IMAGE_LIMIT)} 张，需视觉模型）
            </label>
          )}
          {available.length > IMAGE_LIMIT && chat.attach && (
            <small>本次发送前 {IMAGE_LIMIT} 张图像，其余仅附素材信息。</small>
          )}
          {cards.some(c => c.kind !== 'image') && <small>视频和音频仅附素材信息。</small>}
        </div>
        <textarea
          ref={prompt}
          aria-label={msg('导演问题', 'Question for the director')}
          rows={3}
          maxLength={QUESTION_LIMIT}
          value={chat.question}
          disabled={chat.pending}
          onChange={e => chat.setQuestion(e.target.value)}
          placeholder="你想怎样改这个镜头？"
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void chat.send();
            }
          }}
        />
        <div className="fo-director-actions">
          {chat.images.length > 0 && (
            <button
              type="button"
              disabled={chat.pending}
              onClick={() => {
                chat.setQuestion(CRITIQUE_QUESTION);
                prompt.current?.focus();
              }}
            >
              {msg('点评所选画面', 'Critique selected images')}
            </button>
          )}
          {chat.pending ? (
            <button type="button" onClick={chat.cancel}>
              停止等待
            </button>
          ) : (
            <button type="submit" className="fo-primary-button" disabled={!ready}>
              {msg('发送', 'Send')}
            </button>
          )}
        </div>
        <small>
          通过当前 API 按供应商规则计费。本次附上最近 {chat.history.length}{' '}
          轮同模型文字，项目保留最近 {TURN_LIMIT} 轮。
        </small>
        {(chat.pending || chat.notice) && (
          <p role="status">{chat.pending ? '正在等待导演回复…' : chat.notice}</p>
        )}
      </form>
    </dialog>
  );
}

function DirectorTurns({
  chat,
  cards,
  end,
}: {
  chat: ReturnType<typeof useDirector>;
  cards: Card[];
  end: RefObject<HTMLDivElement | null>;
}) {
  return (
    <section aria-label={msg('对话记录', 'Conversation history')} className="fo-director-turns">
      {chat.turns.map(turn => (
        <article key={turn.id}>
          <h3>{turn.question}</h3>
          <small>
            {PROVIDERS[turn.provider].label} · {turn.model}
          </small>
          {turn.context && (
            <details>
              <summary>本轮素材</summary>
              <p>{turn.context}</p>
            </details>
          )}
          <p>{turn.answer}</p>
          {!!turn.regions?.length && <RegionNotes regions={turn.regions} cards={cards} />}
          <button type="button" onClick={() => chat.saveNote(turn)}>
            {msg('存为画布笔记', 'Save as canvas note')}
          </button>
        </article>
      ))}
      <div ref={end} />
    </section>
  );
}
