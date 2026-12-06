import { contextBridge, ipcRenderer } from 'electron';
import { DESKTOP_CHANNELS as CHANNELS, isAppLocale, type DesktopBridge } from '@frameout/shared';

const closeHandlers = new Set<() => Promise<void>>();

ipcRenderer.on(CHANNELS.prepareClose, async (_event, token: string) => {
  const results = await Promise.allSettled(
    [...closeHandlers].map(handler => Promise.resolve().then(handler)),
  );
  ipcRenderer.send(
    CHANNELS.closeReady,
    token,
    results.every(result => result.status === 'fulfilled'),
  );
});

const systemLanguage = process.argv
  .find(value => value.startsWith('--frameout-system-locale='))
  ?.split('=')[1];
const bridge: DesktopBridge = {
  systemLocale: isAppLocale(systemLanguage) ? systemLanguage : undefined,
  platform: process.platform,
  comfyUpscale: {
    checkVideo: port => ipcRenderer.invoke(CHANNELS.comfyUpscaleVideoInfo, port),
    runVideo: (p, m, id, input) =>
      ipcRenderer.invoke(CHANNELS.comfyUpscaleVideoRun, p, m, id, input),
    models: port => ipcRenderer.invoke(CHANNELS.comfyUpscaleModels, port),
    run: (port, model, id, image) =>
      ipcRenderer.invoke(CHANNELS.comfyUpscaleRun, port, model, id, image),
    stop: id => ipcRenderer.invoke(CHANNELS.comfyUpscaleStop, id),
  },
  subtitleRepair: {
    check: () => ipcRenderer.invoke(CHANNELS.subtitleRepairInfo),
    render: (video, region) => ipcRenderer.invoke(CHANNELS.subtitleRepairRun, video, region),
    cancel: () => ipcRenderer.invoke(CHANNELS.subtitleRepairCancel),
  },
  speech: {
    capabilities: () => ipcRenderer.invoke(CHANNELS.speechInfo),
    chooseModel: () => ipcRenderer.invoke(CHANNELS.speechModel),
    synthesize: (text, voice, rate) =>
      ipcRenderer.invoke(CHANNELS.speechNarrate, text, voice, rate),
    transcribe: wav => ipcRenderer.invoke(CHANNELS.speechTranscribe, wav),
    cancel: () => ipcRenderer.invoke(CHANNELS.speechCancel),
  },
  jianying: {
    save: (name, files) => ipcRenderer.invoke(CHANNELS.jianyingSave, name, files),
  },
  storage: {
    read: key => ipcRenderer.invoke(CHANNELS.storageRead, key),
    write: (key, data) => ipcRenderer.invoke(CHANNELS.storageWrite, key, data),
  },
  openTemporaryDownload: url => ipcRenderer.invoke(CHANNELS.openTemporaryDownload, url),
  openProviderConsole: url => ipcRenderer.invoke(CHANNELS.openProviderConsole, url),
  secrets: {
    available: () => ipcRenderer.invoke(CHANNELS.secretsAvailable),
    read: () => ipcRenderer.invoke(CHANNELS.secretsRead),
    write: (provider, key) => ipcRenderer.invoke(CHANNELS.secretsWrite, provider, key),
  },
  onBeforeClose(handler) {
    closeHandlers.add(handler);
    return () => closeHandlers.delete(handler);
  },
};

contextBridge.exposeInMainWorld('frameoutDesktop', bridge);
