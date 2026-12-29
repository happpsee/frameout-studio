import { msg } from '../../i18n';
import type { AIConfig, Card, ProjectState } from '../../types';
import { freeSpot, STEP_X } from '../canvas/canvas-layout';
import { encodeReference } from '../generation/consistency';
import type {
  EngineImageRequest,
  EngineOutcome,
  EngineVideoRequest,
} from '../generation/useEngineTasks';
import { formatYuan, quote } from '../generation/pricing';
import { sourced } from '../../shell/settings/account';
import { pictureRoom, prepareCast, type CastRequest } from '../world/cast';
import { AgentCommandError } from './agent-bridge';
import { cardDataUrl, soundDataUrl } from './media-data';

export type GenerateDeps = {
  project: ProjectState;
  engine: {
    run: (request: EngineImageRequest, signal: AbortSignal) => Promise<EngineOutcome>;
    runVideo: (request: EngineVideoRequest, signal: AbortSignal) => Promise<EngineOutcome>;
  } | null;
  config: AIConfig;
  toast: (message: string) => void;
};

const text = (value: unknown, name: string) => {
  if (typeof value !== 'string' || !value.trim())
    throw new AgentCommandError('INVALID_ARGS', msg(`缺少${name}`, `Missing ${name}`));
  return value.trim();
};
const ids = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function cardsOf(project: ProjectState, list: string[], kind?: Card['kind']) {
  return list.map(id => {
    const card = project.cards.find(item => item.id === id);
    if (!card)
      throw new AgentCommandError('NO_CARD', msg(`没有这张卡片：${id}`, `Card not found: ${id}`));
    if (card.missingMedia || (card.job?.status && card.job.status !== 'succeeded'))
      throw new AgentCommandError(
        'CARD_NOT_READY',
        msg(
          `「${card.name}」还没生成好或素材缺失`,
          `“${card.name}” is still generating or has missing media.`,
        ),
      );
    if (kind && card.kind !== kind)
      throw new AgentCommandError(
        'INVALID_ARGS',
        msg(
          `「${card.name}」不是${kind === 'image' ? '图片' : '视频'}`,
          `“${card.name}” is not a card of type ${kind}.`,
        ),
      );
    return card;
  });
}

function ready(deps: GenerateDeps) {
  if (!deps.engine)
    throw new AgentCommandError(
      'NO_ENGINE',
      msg('生成任务只在帧外桌面版里可用', 'Generation tasks require the desktop app.'),
    );
  if (!deps.config.key)
    throw new AgentCommandError(
      'NEEDS_KEY',
      msg(
        '帧外还没连接生成服务，请用户先在设置里填 Key',
        'Open API settings and enter a provider key first.',
      ),
    );
  return deps.engine;
}

/** Where a new card goes: the given spot, or the first free one right of `near`. */
function spot(project: ProjectState, args: Record<string, unknown>, near?: Card) {
  const x = num(args.x);
  const y = num(args.y);
  if (x !== undefined && y !== undefined) return { x, y };
  const start = near ? { x: near.x + STEP_X, y: near.y } : { x: 0, y: 0 };
  return freeSpot(project.cards, start);
}

/**
 * The project's cast the prompt names, as the studio sends it: their notes in the prompt and
 * their sheet pictures after `base` references, encoded and released here.
 */
async function castFor(
  deps: GenerateDeps,
  prompt: string,
  base: number,
  o: { video: boolean; firstFrame?: boolean },
) {
  const cast = await prepareCast({
    text: prompt,
    world: deps.project.world,
    room: pictureRoom({
      provider: deps.config.provider,
      imageModel: deps.config.imageModel,
      base,
      ...o,
    }),
  });
  try {
    const pictures = await Promise.all(cast.cards.map(card => encodeReference(card)));
    return { cast, pictures };
  } finally {
    cast.release();
  }
}
/** What the agent is told of the cast it brought in. */
const castNote = (cast: CastRequest) =>
  cast.hits.length
    ? {
        cast: cast.hits.map(hit => hit.asset.name),
        castPictures: cast.plan.picked.length,
      }
    : {};

/** Starts a generation and answers at once with the new card; the agent waits with wait_card. */
function start(
  deps: GenerateDeps,
  run: (onCard: (id: string) => void) => Promise<EngineOutcome>,
  what: string,
) {
  let cardId = '';
  void run(id => (cardId = id)).then(
    outcome =>
      deps.toast(
        outcome.ok
          ? msg(`Claude 的${what}已生成`, `Claude finished generating the ${what}.`)
          : outcome.message,
      ),
    (error: Error) => deps.toast(error.message),
  );
  if (!cardId)
    throw new AgentCommandError(
      'FAILED',
      msg(`${what}没有开始`, `Could not start the ${what} task.`),
    );
  return cardId;
}

/** generate_image: Seedream with up to 14 reference cards; the prompt names them 图1… in order. */
export async function generateImage(deps: GenerateDeps, args: Record<string, unknown>) {
  const prompt = text(args.prompt, msg('提示词', 'prompt'));
  const references = cardsOf(deps.project, ids(args.references), 'image');
  const config = sourced(
    { ...deps.config, ...(typeof args.size === 'string' ? { imageSize: args.size } : {}) },
    'image',
  );
  const { cast, pictures } = await castFor(deps, prompt, references.length, { video: false });
  const sent = references.length + pictures.length;
  const price = quote(config, 'image', sent);
  if (args.dryRun)
    return {
      estimatedYuan: price,
      ...castNote(cast),
      note: msg('只报价，未生成', 'Estimate only. No generation was submitted.'),
    };
  const engine = ready({ ...deps, config });
  const encoded = [
    ...(await Promise.all(references.map(card => encodeReference(card)))),
    ...pictures,
  ];
  const cardId = start(
    deps,
    onCard =>
      engine.run(
        {
          text: prompt,
          prompt: cast.prompt(prompt, references.length + 1),
          references: encoded,
          config,
          at: spot(deps.project, args, references[0]),
          label: sent ? `AI 生成图片 · 参考 ${sent}` : 'AI 生成图片',
          ...(references.length ? { referenceIds: references.map(card => card.id) } : {}),
          ...cast.record,
          onCard,
        },
        new AbortController().signal,
      ),
    msg('图片', 'image'),
  );
  deps.toast(
    msg(
      `Claude 开始生成图片${price !== null ? `（约 ${formatYuan(price)}）` : ''}`,
      `Claude started image generation${price !== null ? ` (about ${formatYuan(price)})` : ''}.`,
    ),
  );
  return { cardId, estimatedYuan: price, ...castNote(cast) };
}

/**
 * generate_video: either from a first frame, or (Ark) with reference images and sound clips
 * the prompt names as @图像N and @音频N, in the order given. Sound clips are cut from videos.
 */
export async function generateVideo(deps: GenerateDeps, args: Record<string, unknown>) {
  const prompt = text(args.prompt, msg('提示词', 'prompt'));
  const [first] = cardsOf(deps.project, ids(args.firstFrame ? [args.firstFrame] : []), 'image');
  const [last] = cardsOf(deps.project, ids(args.lastFrame ? [args.lastFrame] : []), 'image');
  if (last && !first) throw new AgentCommandError('INVALID_ARGS', '尾帧要和首帧一起用');
  const images = cardsOf(deps.project, ids(args.images), 'image');
  const sounds = (Array.isArray(args.sounds) ? args.sounds : []).map(raw => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const [card] = cardsOf(deps.project, ids([item.cardId]), 'video');
    return { card, from: num(item.from) ?? 0, length: num(item.length) ?? 5 };
  });
  if (first && (images.length || sounds.length))
    throw new AgentCommandError(
      'INVALID_ARGS',
      msg(
        '首帧和参考图/参考音频不能同时用；要定首帧，请在提示词里写「以 @图像1 作为首帧」',
        'Choose either a first frame or image/audio references. To use a reference as the first frame, specify it in your prompt using @图像1.',
      ),
    );
  const config: AIConfig = sourced(
    {
      ...deps.config,
      ...(num(args.duration) ? { duration: Math.round(num(args.duration)!) } : {}),
      ...(typeof args.ratio === 'string' ? { videoRatio: args.ratio } : {}),
      ...(typeof args.resolution === 'string' ? { resolution: args.resolution } : {}),
    },
    'video',
  );
  const price = quote(config, 'video', 0, !first);
  const { cast, pictures } = await castFor(deps, prompt, images.length, {
    video: true,
    firstFrame: Boolean(first),
  });
  if (args.dryRun)
    return {
      estimatedYuan: price,
      ...castNote(cast),
      note: msg('只报价，未生成', 'Estimate only. No generation was submitted.'),
    };
  const engine = ready({ ...deps, config });
  const reference = first ? await cardDataUrl(first) : undefined;
  const lastFrame = last ? await cardDataUrl(last) : undefined;
  const encoded = [...(await Promise.all(images.map(card => encodeReference(card)))), ...pictures];
  const audios = await Promise.all(
    sounds.map(item => soundDataUrl(item.card, item.from, item.length)),
  );
  const cardId = start(
    deps,
    onCard =>
      engine.runVideo(
        {
          text: prompt,
          prompt: cast.prompt(prompt, images.length + 1),
          reference,
          lastFrame,
          lastFrameId: last?.id,
          soundReferences: sounds.map(({ card, from, length }) => ({
            cardId: card.id,
            from,
            length,
          })),
          images: encoded,
          audios,
          referenceIds: images.map(card => card.id),
          ...cast.record,
          source: first,
          config,
          at: spot(deps.project, args, first ?? images[0]),
          onCard,
        },
        new AbortController().signal,
      ),
    msg('视频', 'video'),
  );
  deps.toast(
    msg(
      `Claude 开始生成视频${price !== null ? `（约 ${formatYuan(price)}）` : ''}`,
      `Claude started video generation${price !== null ? ` (about ${formatYuan(price)})` : ''}.`,
    ),
  );
  return { cardId, estimatedYuan: price, ...castNote(cast) };
}

/** card_status: whether a generation has finished, failed or is still running. */
export function cardStatus(project: ProjectState, id: unknown) {
  const card = project.cards.find(item => item.id === id);
  if (!card)
    throw new AgentCommandError(
      'NO_CARD',
      msg(`没有这张卡片：${String(id)}`, `Card not found: ${String(id)}`),
    );
  const status = card.job?.status ?? (card.missingMedia ? 'missing' : 'ready');
  return {
    cardId: card.id,
    kind: card.kind,
    status: status === 'succeeded' ? 'ready' : status,
    ...(card.job?.error ? { error: card.job.error } : {}),
    ...(card.duration ? { seconds: card.duration } : {}),
  };
}
