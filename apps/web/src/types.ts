import type { AIConfig, ProviderId } from '@frameout/shared';
import type { Production, ScriptVersion } from './core/production/book';

export type { AIConfig };
export type Provider = ProviderId;
export type ReferenceRole = 'character' | 'scene' | 'prop' | 'style';
export interface VideoJob {
  id: string;
  provider: Provider;
  status: string;
  error?: string;
  prompt: string;
  config: Omit<AIConfig, 'key'>;
  progress?: number;
  /** Desktop: the local task engine is polling it, not the page. */
  engine?: boolean;
  grid?: import('./core/storyboard/pending-grid').PendingGrid;
}
export interface Card {
  id: string;
  x: number;
  y: number;
  name: string;
  src: string;
  /** `audio` is sound only: it can go on the film's sound track, never be a shot or a reference. */
  kind: 'image' | 'video' | 'audio';
  crop?: string;
  tone?: string;
  motion?: boolean;
  label?: string;
  size?: string;
  ratio?: string;
  provider?: string;
  duration?: number;
  poster?: string;
  mediaId?: string;
  missingMedia?: boolean;
  sessionOnly?: boolean;
  remoteTemporary?: boolean;
  job?: VideoJob;
  /** Full prompt the card was generated from. */
  prompt?: string;
  /** Generated video: id of the image card used as the first frame; '' for text-to-video. */
  sourceId?: string;
  /** Stable group shared by regenerated takes; independent of the selected shot in the cut. */
  takeGroupId?: string;
  /** Generated image: ids of the cards sent as reference images. */
  referenceIds?: string[];
  /** Generated with these cast members of the project's world (see core/world/cast.ts). */
  cast?: import('./core/world/cast').CastEntry[];
  /** Provider preferences used for this image, kept even after a desktop task completes. */
  generationConfig?: Omit<AIConfig, 'key'>;
  lastFrameId?: string;
  soundReferences?: { cardId: string; from: number; length: number }[];
  /** Text and script notes whose words go into this card's prompt, in order. */
  textIds?: string[];
  /** Names given to the lines into this card, by the id of the card each line comes from. */
  linkNames?: Record<string, string>;
  /** What a reference image is a reference for; told to the model with the image. */
  role?: ReferenceRole;
  /** Id of the script note whose shot plan made this card. */
  noteId?: string;
  /** A shot the AI broke a script into: how it is framed and timed, and what is said in it. */
  storyboard?: import('./core/storyboard/shot-cards').StoryboardShot;
  /** The line used for this result, independent of later edits or other takes. */
  lineAtGeneration?: import('./core/storyboard/input-versions').ShotLine;
  model?: string;
  mimeType?: string;
  requestId?: string;
  generatedAt?: string;
}
/** Text on the canvas. A script holds one shot per line and can be made into a shot plan. */
export interface Note {
  id: string;
  x: number;
  y: number;
  kind: 'text' | 'script';
  title: string;
  text: string;
}
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}
export interface Shot {
  id: string;
  cardId: string;
  /** Seconds the shot plays. */
  duration: number;
  /** Seconds into the card where the shot starts; 0 when absent. */
  from?: number;
  /** Loudness of the card's own sound, 0 to 1; 1 when absent. */
  volume?: number;
  /** Seconds over which the shot comes up from black, and goes down to black (picture and its own sound). */
  fadeIn?: number;
  fadeOut?: number;
}
/**
 * A piece of a video's sound placed on the film: `from` seconds into the clip, `length` long,
 * starting `at` seconds into the film. It replaces the shots' own sound there, or mixes over it.
 */
export interface SoundClip {
  id: string;
  cardId: string;
  from: number;
  length: number;
  at: number;
  mode: 'replace' | 'mix';
  /** A narration take attached with the shot voiceover tool. */
  narration?: true;
  /** A storyboard line read aloud in its speaker's voice (台词配音). */
  line?: true;
  /** 0 to 1. */
  volume: number;
  /**
   * Tied to a shot's picture: the clip starts at second `time` of that shot's card, wherever the
   * shot is moved or trimmed. `at` is then only where it was when it was last placed.
   */
  follow?: { shotId: string; time: number };
  /** Seconds over which the clip fades in at its start and out at its end; 0 when absent. */
  fadeIn?: number;
  fadeOut?: number;
}
/** A line of text shown over the film from second `at` for `length` seconds. */
export interface Subtitle {
  id: string;
  text: string;
  at: number;
  length: number;
  /** Tied to a shot's picture, as a sound clip can be: shown at second `time` of its card. */
  follow?: { shotId: string; time: number };
}
/**
 * The film's background music: one audio or video card's sound laid under the whole film,
 * repeated when it is shorter, cut when it is longer.
 */
export interface FilmMusic {
  cardId: string;
  /** 0 to 1. */
  volume: number;
  /** Second of the music to start from. */
  from: number;
  /** Second of the film where the music comes in; 0 when absent. */
  at?: number;
  fadeIn: number;
  fadeOut: number;
  /** Line the music up with the film's start, or make it end with the film. */
  align: 'start' | 'end';
}
export interface WorkspaceSnapshot {
  production?: Production;
  /** The world this project belongs to, and its cast. */
  world?: import('./core/world/cast').ProjectWorld;
  /** 精剪: the AI MediaKit editing project this project's film is cut in. */
  fineCut?: { projectId: string };
  reviews?: import('./core/film/reviews').ShotReview[];
  version: 1;
  title: string;
  camera: Camera;
  selected: string | null;
  cards: Card[];
  sequence: Shot[];
  notes?: Note[];
  /** Sound placed on the film on top of, or instead of, the shots' own sound. */
  sounds?: SoundClip[];
  /** Where the film card sits on the canvas, once it has been moved. */
  film?: { x: number; y: number };
  music?: FilmMusic;
  consistency?: Consistency;
  /** Lines of text shown over the film, burned into the exported picture. */
  subtitles?: Subtitle[];
  /** Voices of speakers who are not characters in the world library, by name (台词配音). */
  voices?: Record<string, string>;
  /** Yuan spent on generated cards that were deleted since, so the total spend still counts them. */
  discardedCost?: number;
}
export interface ProjectCheckpoint {
  id: string;
  name: string;
  createdAt: number;
  state: WorkspaceSnapshot;
}
export type StepStatus = 'queued' | 'running' | 'paused' | 'failed' | 'succeeded' | 'cancelled';
/** A reference to an existing card or the future result of another generation step. */
export interface WorkflowInput {
  source: 'card' | 'step';
  id: string;
  role: 'reference' | 'firstFrame' | 'lastFrame' | 'sound';
  from?: number;
  length?: number;
}
export interface WorkflowStep {
  id: string;
  prompt: string;
  mode: GenerationMode;
  status: StepStatus;
  dependsOn?: string;
  inputs?: WorkflowInput[];
  config?: Omit<AIConfig, 'key'>;
  textIds?: string[];
  /** An empty shot card on the canvas that the image takes the place of. */
  replace?: string;
  lineAtGeneration?: Card['lineAtGeneration'];
  outputCardId?: string;
  error?: string;
}
interface WorkflowEvent {
  id: string;
  at: number;
  message: string;
  stepId?: string;
}
export interface Workflow {
  /** Optional estimate cap for the queued submissions at the next start. */
  budgetYuan?: number;
  id: string;
  status: 'draft' | 'running' | 'paused' | 'completed';
  createdAt: number;
  templateName?: string;
  steps: WorkflowStep[];
  events: WorkflowEvent[];
  config: Omit<AIConfig, 'key'>;
  checkpointId?: string;
  origin?: { x: number; y: number };
  /** The script note this plan was made from. */
  noteId?: string;
}
/** Kept across shots: notes appended to every prompt, and image cards sent as references. */
export interface Consistency {
  notes: string;
  references: string[];
}
export interface ProjectState extends WorkspaceSnapshot {
  director?: import('./core/director/session').DirectorSession;
  usage?: import('./core/generation/usage-history').UsageEntry[];
  scriptVersions?: ScriptVersion[];
  workflow?: Workflow;
  checkpoints?: ProjectCheckpoint[];
}
export type UpdateProject = (recipe: (draft: ProjectState) => void, record?: boolean) => void;
export type GenerationMode = 'image' | 'video';
