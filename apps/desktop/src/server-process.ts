// Runs in Electron's utilityProcess: serves the bundled UI, the relay and the task engine
// on a private loopback port, then reports the origin to the main process.
import http from 'node:http';
import { createApp, settingsFromEnv } from '@frameout/server';

export type ServerMessage = { type: 'ready'; url: string };

declare const FRAMEOUT_DEFAULT_CLOUD: string;
const env = {
  ...process.env,
  FRAMEOUT_CLOUD_URL: process.env.FRAMEOUT_CLOUD_URL ?? FRAMEOUT_DEFAULT_CLOUD,
};
const HOST = '127.0.0.1';
const server = http.createServer();

server.listen(0, HOST, () => {
  const { port } = server.address() as { port: number };
  const origin = `http://${HOST}:${port}`;
  // Only requests addressed to the loopback host are served (DNS rebinding). The user runs this
  // server, so the page may add video manifests to the app's folder.
  const settings = {
    ...settingsFromEnv(env, { desktop: true }),
    allowedHosts: [HOST],
    importManifests: true,
  };
  server.on('request', createApp(settings));
  const message: ServerMessage = { type: 'ready', url: `${origin}/` };
  process.parentPort.postMessage(message);
});
