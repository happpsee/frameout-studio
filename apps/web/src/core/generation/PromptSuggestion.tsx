import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { AIConfig } from '../../types';
import Icon from '../../ui/Icon';
import { optimizePrompt, type OptimizeInput, type Optimized } from './prompt-optimizer';
import './PromptSuggestion.css';

type Target = OptimizeInput['target'];
type State =
  | { status: 'idle' }
  | { status: 'loading'; target: Target }
  | { status: 'error'; target: Target; message: string }
  | { status: 'ready'; target: Target; result: Optimized };

const targetLabel = (target: Target) =>
  target === 'image'
    ? msg('Seedream 图片', 'Seedream image')
    : msg('Seedance 视频', 'Seedance video');

/** The prompt split into plain runs and the phrases the rewrite added, for highlighting. */
export function highlight(prompt: string, added: string[]) {
  const phrases = added.filter(Boolean).sort((a, b) => b.length - a.length);
  const parts: { text: string; added: boolean }[] = [];
  let plain = '';
  for (let i = 0; i < prompt.length;) {
    const hit = phrases.find(phrase => prompt.startsWith(phrase, i));
    if (hit) {
      if (plain) parts.push({ text: plain, added: false });
      parts.push({ text: hit, added: true });
      plain = '';
      i += hit.length;
    } else plain += prompt[i++];
  }
  if (plain) parts.push({ text: plain, added: false });
  return parts;
}

interface Options {
  config: AIConfig;
  /** The director's chat model (see director-brain). */
  model: string;
  /** What the prompt is for; the first is the default, a second can be switched to. */
  targets: Target[];
  /** The idea and its context, read when the user asks. */
  input: (target: Target) => OptimizeInput;
  /** A short line about the context, shown in the panel's header ("首帧 · 5 秒"). */
  facts?: (target: Target) => string;
  onUse: (prompt: string) => void;
}

/**
 * "优化" for a prompt box: asks the chat model for a better prompt and shows it as a suggestion
 * under the box. Nothing the user typed changes until they choose "用这个".
 */
export function usePromptOptimizer({ config, model, targets, input, facts, onUse }: Options) {
  const [state, setState] = useState<State>({ status: 'idle' });
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const run = (target: Target, previous?: string) => {
    const request = { ...input(target), ...(previous ? { previous } : {}) };
    if (!request.idea.trim())
      return setState({
        status: 'error',
        target,
        message: msg('先写一句想法，再让导演改', 'Write an idea first.'),
      });
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setState({ status: 'loading', target });
    optimizePrompt(config, model, request, controller.signal).then(
      result => setState({ status: 'ready', target, result }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error
            ? error.message
            : msg('导演没有回复，请稍后再试', 'The director did not answer. Try again.');
        setState({ status: 'error', target, message });
      },
    );
  };
  const close = () => {
    pending.current?.abort();
    setState({ status: 'idle' });
  };
  const loading = state.status === 'loading';

  const button = (
    <button
      type="button"
      className="fo-optimize-button"
      disabled={loading}
      title={msg(
        '导演按 Seedream / Seedance 的写法改写，认得世界观里的人物；按次计费，很便宜',
        'The director rewrites it the way Seedream and Seedance read best, knowing the world’s cast. Billed per use, very cheap.',
      )}
      onClick={() => run(state.status === 'idle' ? targets[0] : state.target)}
    >
      <Icon name="sparkles" />
      {loading ? msg('导演在改…', 'Rewriting…') : msg('导演改写', 'Director rewrite')}
    </button>
  );
  if (state.status === 'idle') return { button, panel: null };

  const { target } = state;
  const other = targets.find(item => item !== target);
  const fact = facts?.(target);
  const panel = (
    <section
      className="fo-suggestion"
      aria-label={msg('导演建议', 'Director suggestion')}
      aria-busy={loading}
    >
      <header>
        <span>
          <Icon name="sparkles" /> {msg('导演建议', 'Director suggestion')} · {targetLabel(target)}
        </span>
        {other && !loading && (
          <button type="button" className="fo-suggestion-link" onClick={() => run(other)}>
            {other === 'video'
              ? msg('改按视频写', 'Write for video')
              : msg('改按图片写', 'Write for an image')}
          </button>
        )}
        {fact && <span>{fact}</span>}
      </header>
      {state.status === 'loading' && (
        <p className="fo-suggestion-note">{msg('正在改写…', 'Rewriting…')}</p>
      )}
      {state.status === 'error' && (
        <p className="fo-suggestion-note" role="alert">
          {state.message}
        </p>
      )}
      {state.status === 'ready' && (
        <>
          <p className="fo-suggestion-text">
            {highlight(state.result.prompt, state.result.added).map((part, index) =>
              part.added ? <mark key={index}>{part.text}</mark> : part.text,
            )}
          </p>
          {state.result.changes.length > 0 && (
            <p className="fo-suggestion-note">
              {msg('改了什么：', 'What changed: ')}
              {state.result.changes.join(' · ')}
            </p>
          )}
        </>
      )}
      <div className="fo-suggestion-actions">
        {state.status === 'ready' && (
          <button
            type="button"
            className="is-primary"
            onClick={() => {
              onUse(state.result.prompt);
              close();
            }}
          >
            {msg('用这个', 'Use this')}
          </button>
        )}
        {state.status !== 'loading' && (
          <button
            type="button"
            onClick={() => run(target, state.status === 'ready' ? state.result.prompt : undefined)}
          >
            {state.status === 'ready' ? msg('再改改', 'Another version') : msg('重试', 'Retry')}
          </button>
        )}
        <button type="button" className="fo-suggestion-dismiss" onClick={close}>
          {msg('不用', 'Dismiss')}
        </button>
      </div>
    </section>
  );
  return { button, panel };
}
