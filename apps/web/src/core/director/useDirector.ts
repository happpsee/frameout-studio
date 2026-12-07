import { useEffect, useRef, useState } from 'react';
import { createClient, isAccountKey, PROVIDERS } from '@frameout/shared';
import { DEEPSEEK_MODEL, sourced } from '../../shell/settings/account';
import type { AIConfig, Card, Note, ProjectState, UpdateProject } from '../../types';
import { encodeReference } from '../generation/consistency';
import { CRITIQUE_QUESTION, critiqueRequest, critiqueText, parseCritique } from './critique';
import { randomId } from '../project/random-id';
import { useWorldLibrary } from '../world/useWorldLibrary';
import { DIRECTOR_MODEL, worldBrief } from './director-brain';
import {
  directorContext,
  directorNotes,
  directorOrigin,
  HISTORY_LIMIT,
  questionWithContext,
  TURN_LIMIT,
  type DirectorTurn,
} from './session';

export interface DirectorProps {
  project: ProjectState;
  update: UpdateProject;
  cards: Card[];
  note?: Note;
  config: AIConfig;
  onSettings: () => void;
  onClose: () => void;
}

export function useDirector({ project, update, cards, note, config }: DirectorProps) {
  const session = project.director;
  const origin = directorOrigin(config.baseUrl || PROVIDERS[config.provider].baseUrl);
  const scope = config.provider + ' ' + (origin ?? '');
  const [edit, setEdit] = useState<{ scope: string; value: string }>();
  const savedModel =
    session?.provider === config.provider && session.origin === origin ? session.model : '';
  // On Ark the director's own fast model, until the user sets another.
  const model =
    edit?.scope === scope
      ? edit.value
      : savedModel || (config.provider === 'ark' ? DIRECTOR_MODEL : '');
  const library = useWorldLibrary();
  const setModel = (value: string) => setEdit({ scope, value });
  const [question, setQuestion] = useState('');
  const [attach, setAttach] = useState(true);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const turns = session?.turns ?? [];
  const history = turns
    .filter(t => t.model === model.trim() && t.provider === config.provider && t.origin === origin)
    .slice(-HISTORY_LIMIT);
  const { context, images } = directorContext(cards, note, attach);
  function saveModel() {
    if (
      session?.provider === config.provider &&
      session.model === model.trim() &&
      session.origin === origin
    )
      return;
    update(d => {
      d.director = {
        provider: config.provider,
        origin,
        model: model.trim(),
        turns: d.director?.turns ?? [],
      };
    }, false);
  }
  async function send() {
    // The user's own key, or the 帧外账号 (then Ark's director model), as chosen for the director.
    const callConfig = sourced(config, 'director', images.length > 0);
    const callModel = isAccountKey(callConfig.key)
      ? DIRECTOR_MODEL
      : callConfig.provider === 'deepseek'
        ? DEEPSEEK_MODEL
        : model.trim();
    if (job.current || !question.trim() || !callModel || !callConfig.key.trim()) return;
    const controller = new AbortController();
    job.current = controller;
    setPending(true);
    setNotice('');
    try {
      const client = createClient(callConfig);
      const encoded = await Promise.all(
        images.map(card => encodeReference(card, controller.signal)),
      );
      const critique = images.length > 0 && question.trim() === CRITIQUE_QUESTION;
      const raw = await client.directorChat({
        model: callModel,
        history: history.map(t => ({
          question: questionWithContext(t.question, t.context),
          answer: critiqueText(t.answer, t.regions).slice(0, 8000),
        })),
        // The director knows the world and its cast, as everywhere else in the studio.
        prompt: [
          worldBrief(project.world, library),
          questionWithContext(
            critique ? critiqueRequest(question.trim()) : question.trim(),
            context,
          ),
        ]
          .filter(Boolean)
          .join('\n\n'),
        quick: true,
        images: encoded,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const turn: DirectorTurn = {
        id: randomId(),
        provider: config.provider,
        origin,
        model: model.trim(),
        question: question.trim(),
        context,
        ...(critique ? parseCritique(raw, images) : { answer: raw }),
      };
      update(d => {
        d.director = {
          provider: config.provider,
          origin,
          model: turn.model,
          turns: [...(d.director?.turns ?? []), turn].slice(-TURN_LIMIT),
        };
      }, false);
      setQuestion('');
    } catch (e) {
      if (!controller.signal.aborted) setNotice(e instanceof Error ? e.message : '导演请求失败');
    } finally {
      if (job.current === controller) job.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  function cancel() {
    job.current?.abort();
    job.current = null;
    setPending(false);
    setNotice('已停止等待，本轮问题保留。');
  }
  function saveNote(turn: DirectorTurn) {
    try {
      update(d => directorNotes(d, turn, cards[0] ?? note));
      setNotice('回复已添加为画布笔记');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '笔记保存失败');
    }
  }
  return {
    model,
    setModel,
    saveModel,
    question,
    setQuestion,
    attach,
    setAttach,
    pending,
    notice,
    turns,
    history,
    images,
    send,
    cancel,
    saveNote,
  };
}
