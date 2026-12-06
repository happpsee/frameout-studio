import type { AppLocale } from './locale.ts';
import type { SecretId } from './providers.ts';

export interface SubtitleRegion {
  frameWidth: number;
  frameHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The API the Electron preload exposes to the page as `window.frameoutDesktop`. */
export interface DesktopBridge {
  platform: string;
  systemLocale?: AppLocale;
  comfyUpscale?: {
    models(port: number): Promise<string[]>;
    checkVideo?(port: number): Promise<void>;
    runVideo?(port: number, model: string, id: string, input: ArrayBuffer): Promise<ArrayBuffer>;
    run(port: number, model: string, id: string, image: ArrayBuffer): Promise<ArrayBuffer>;
    stop(id: string): Promise<void>;
  };
  subtitleRepair?: {
    check(): Promise<string>;
    render(video: ArrayBuffer, region: SubtitleRegion): Promise<ArrayBuffer>;
    cancel(): Promise<void>;
  };
  speech?: {
    capabilities(): Promise<{
      voices: { name: string; locale: string }[];
      whisper: boolean;
      model: string;
    }>;
    chooseModel(): Promise<string>;
    synthesize(text: string, voice: string, rate: number): Promise<ArrayBuffer>;
    transcribe(wav: ArrayBuffer): Promise<string>;
    cancel(): Promise<void>;
  };
  /** Puts a 剪映 draft into 剪映's draft folder; answers with the draft's name, or '' if the user gave up choosing the folder. */
  jianying?: {
    save(name: string, files: { name: string; data: ArrayBuffer }[]): Promise<string>;
  };
  storage: {
    read(key: string): Promise<ArrayBuffer | null>;
    write(key: string, data: ArrayBuffer): Promise<void>;
  };
  onBeforeClose(callback: () => Promise<void>): () => void;
  openTemporaryDownload(url: string): Promise<void>;
  openProviderConsole(url: string): Promise<void>;
  /** Keys the user chose to remember, encrypted by the OS keychain in the main process. */
  secrets: {
    available(): Promise<boolean>;
    read(): Promise<Partial<Record<SecretId, string>>>;
    write(id: SecretId, key: string | null): Promise<void>;
  };
}

/** IPC channels between the preload and the main process. */
export const DESKTOP_CHANNELS = {
  comfyUpscaleVideoInfo: 'frameout:upscale:video-info',
  comfyUpscaleVideoRun: 'frameout:upscale:video-run',
  comfyUpscaleModels: 'frameout:upscale:models',
  comfyUpscaleRun: 'frameout:upscale:run',
  comfyUpscaleStop: 'frameout:upscale:stop',
  subtitleRepairInfo: 'frameout:subtitle-repair:info',
  subtitleRepairRun: 'frameout:subtitle-repair:run',
  subtitleRepairCancel: 'frameout:subtitle-repair:cancel',
  speechInfo: 'frameout:speech:info',
  speechModel: 'frameout:speech:model',
  speechNarrate: 'frameout:speech:narrate',
  speechTranscribe: 'frameout:speech:transcribe',
  speechCancel: 'frameout:speech:cancel',
  jianyingSave: 'frameout:jianying:save',
  storageRead: 'frameout:storage:read',
  storageWrite: 'frameout:storage:write',
  openTemporaryDownload: 'frameout:open-temporary-download',
  openProviderConsole: 'frameout:open-provider-console',
  secretsAvailable: 'frameout:secrets:available',
  secretsRead: 'frameout:secrets:read',
  secretsWrite: 'frameout:secrets:write',
  prepareClose: 'frameout:prepare-close',
  closeReady: 'frameout:close-ready',
} as const;

/** Stands in a 剪映 draft's JSON for the folder the draft lands in; the desktop app fills it in. */
export const JIANYING_DRAFT_ROOT = '{{FRAMEOUT_JIANYING_DRAFT}}';
