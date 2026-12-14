// A provider manifest: one JSON file saying how a video service is asked to make a clip and how
// its answers are read. The client keeps the transport (keys, relay, timeouts, checks); the
// manifest only shapes requests and reads replies, so a new service is a new file, not new code.
import { evaluate, type Json } from './expression.ts';
import arkVideo from './ark-video.json' with { type: 'json' };
import klingVideo from './kling-video.json' with { type: 'json' };
import minimaxVideo from './minimax-video.json' with { type: 'json' };
import viduVideo from './vidu-video.json' with { type: 'json' };
import wanVideo from './wan-video.json' with { type: 'json' };

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface VideoManifest {
  id: string;
  label: string;
  /**
   * What the server's relay lets through: a regular expression on the path that creates a task,
   * and one on the path that asks about it, whose one group is the task's id.
   */
  routes: { create: string; poll: string };
  /** What a created video is charged by, worked out from `{path, body}` of the create request. */
  billing: { model: Json; resolution: Json; seconds: Json };
  /** Authorization header scheme; `Bearer` when left out. */
  authScheme?: string;
  /** Paths are relative to the provider's base URL; the create path may be worked out from `{request}`. */
  create: { path: Json; body: Json };
  /** `{{taskId}}` is replaced by the task's id. */
  poll: { path: string };
  /** Each read from `{response}`: the reply's JSON. */
  response: {
    taskId: Json;
    status: Json;
    video: Json;
    model?: Json;
    progress?: Json;
    errorCode?: Json;
    errorMessage?: Json;
  };
  /** The service's own status words, and what each means. */
  statuses: Record<string, TaskStatus>;
}

/** What making and asking about a video needs; a service's own manifest leaves billing out. */
export type VideoCalls = Omit<VideoManifest, 'billing'>;

/**
 * A video service added by whoever runs the server, from a JSON file in FRAMEOUT_MANIFESTS_DIR.
 * It says where it is and how its key is sent, and which model to ask for.
 */
export interface CustomVideoManifest extends VideoCalls {
  baseUrl: string;
  authScheme: string;
  defaultModel: string;
  durations?: number[];
  resolutions?: string[];
}

/** What a manifest is given to build a request with. */
export interface VideoRequest {
  model: string;
  prompt: string;
  duration: number;
  resolution: string;
  ratio: string;
  firstFrame?: string;
  lastFrame?: string;
  images: string[];
  audios: string[];
}

// JSON files are typed by their contents; they are trusted to be manifests here, and are tested.
export const VIDEO_MANIFESTS: Readonly<Record<string, VideoManifest>> = Object.freeze({
  ark: arkVideo as unknown as VideoManifest,
  dashscope: wanVideo as unknown as VideoManifest,
  kling: klingVideo as unknown as VideoManifest,
  minimax: minimaxVideo as unknown as VideoManifest,
  vidu: viduVideo as unknown as VideoManifest,
});

/** The Authorization header for a provider's key, in the provider's own scheme. */
export const authorizationFor = (provider: string, key: string) =>
  `${(Object.hasOwn(VIDEO_MANIFESTS, provider) && VIDEO_MANIFESTS[provider].authScheme) || 'Bearer'} ${key}`;

const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

export const createCall = (manifest: VideoCalls, request: VideoRequest) => ({
  path: String(evaluate(manifest.create.path, { request })),
  body: evaluate(manifest.create.body, { request }),
});

export const pollPath = (manifest: VideoCalls, taskId: string) =>
  manifest.poll.path.replaceAll('{{taskId}}', encodeURIComponent(taskId));

/** A reply, read the manifest's way. `status` is null when the service's word is not listed. */
export function readTask(manifest: VideoCalls, response: unknown) {
  const read = (field: Json | undefined) =>
    field === undefined ? undefined : evaluate(field, { response });
  const rawStatus = text(read(manifest.response.status));
  return {
    taskId: text(read(manifest.response.taskId)),
    rawStatus,
    status: Object.hasOwn(manifest.statuses, rawStatus) ? manifest.statuses[rawStatus] : null,
    video: text(read(manifest.response.video)),
    model: text(read(manifest.response.model)),
    progress: read(manifest.response.progress),
    errorCode: text(read(manifest.response.errorCode)),
    errorMessage: text(read(manifest.response.errorMessage)),
  };
}

/** Whether a path creates a task (`create`), asks about one (`poll`), or neither (null). */
export function routeOf(manifest: VideoCalls, method: string, path: string) {
  if (method === 'POST' && new RegExp(manifest.routes.create).test(path)) return 'create';
  if (method === 'GET' && new RegExp(manifest.routes.poll).test(path)) return 'poll';
  return null;
}

/** The id of the task a poll path asks about; null when it is not a poll path. */
export const polledTaskId = (manifest: VideoCalls, path: string) =>
  new RegExp(manifest.routes.poll).exec(path)?.[1] ?? null;

/** What a create request is charged by. */
export function billedVideo(manifest: VideoManifest, path: string, body: unknown) {
  const read = (field: Json) => evaluate(field, { path, body });
  return {
    model: text(read(manifest.billing.model)),
    resolution: text(read(manifest.billing.resolution)),
    seconds: Number(read(manifest.billing.seconds)) || 0,
  };
}
