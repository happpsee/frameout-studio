import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, it, onTestFinished } from 'vitest';
import { checkIntegrations } from '../../../tools/cloud-integrations.mts';
import { createApp } from './app.ts';
import { createSettings, settingsFromEnv } from './config.ts';
import type { OPENAPI } from './openapi.ts';
import type { FetchImpl } from './relay.ts';

const flag = 'FRAMEOUT_API_FILE_LIMIT_MB';
const mib = 1024 * 1024;
const token = 'a'.repeat(32);
const auth = { authorization: 'Bearer ' + token };
const media = { ...auth, 'content-type': 'image/png' };

it('passes the file limit to the Node app via Compose', async () => {
  const compose = await fs.readFile(new URL('../../../compose.yaml', import.meta.url), 'utf8');
  const app = compose.split(/^ {2}app:$/m)[1]?.split(/^ {2}\S/m)[0];
  const env = app?.split(/^ {4}environment:$/m)[1]?.split(/^ {4}\S/m)[0];
  expect(env?.split(/\r?\n/)).toContain(
    '      FRAMEOUT_API_FILE_LIMIT_MB: "${FRAMEOUT_API_FILE_LIMIT_MB:-}"',
  );
});

it('defaults to 500 MiB and validates the range before startup and deployment', () => {
  expect(createSettings().apiFileLimitMb).toBe(500);
  expect(settingsFromEnv({}).apiFileLimitMb).toBe(500);
  for (const value of ['', '  ', '1', ' 2 ', '499', '500']) {
    expect(settingsFromEnv({ [flag]: value }).apiFileLimitMb).toBe(Number(value) || 500);
    expect(() => checkIntegrations({ [flag]: value })).not.toThrow();
  }
});

for (const check of [settingsFromEnv, checkIntegrations] as const) {
  it(check.name + ' rejects invalid file limits without disclosing the value', () => {
    for (const value of ['0', '-1', '501', '1.0', '2mb', '+1', '1e2', '0x10', 'secret-fixture']) {
      const read = () => check({ [flag]: value });
      expect(read).toThrow(flag);
      expect(read).not.toThrow('secret-fixture');
    }
  });
}

async function serve(limit = '1', accounts?: FetchImpl) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-upload-limit-'));
  const settings = settingsFromEnv({
    FRAMEOUT_TASKS_DIR: dir,
    FRAMEOUT_AGENT_TOKEN: token,
    FRAMEOUT_API_TOKENS: 'crew:' + token,
    [flag]: limit,
  });
  if (accounts) {
    settings.storageDirectory = path.join(dir, 'storage');
    settings.accountApi = { url: 'http://accounts.test', token: 'fixture' };
    settings.sweepHolds = false;
  }
  const server = http.createServer(
    createApp(settings, {
      objectStore: null,
      fetch:
        accounts ??
        (async () => {
          throw new Error('No upstream requests');
        }),
    }),
  );
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api';
  return { base, files: base + '/v1/files', data: path.join(dir, 'files') };
}

it('describes the active limit per server with sendable media and the 413 contract', async () => {
  for (const limit of [1, 500]) {
    const { base } = await serve(String(limit));
    const spec = (await (await fetch(base + '/v1/openapi.json')).json()) as typeof OPENAPI;
    const post = spec.paths['/files'].post;
    expect(post.requestBody.description).toContain(limit + ' MiB');
    expect(post.requestBody['x-max-bytes']).toBe(limit * mib);
    expect(post.responses[401]).toBeTruthy();
    expect(post.responses[413].description).toContain('BODY_TOO_LARGE');
  }
});

it('saves exactly the configured number of bytes and rejects one more without leaving files', async () => {
  const { files, data } = await serve();
  const upload = (bytes: number) =>
    fetch(files, { method: 'POST', headers: media, body: Buffer.alloc(bytes, 3) });
  const stored = await upload(mib);
  expect(stored.status).toBe(201);
  const { id, size } = (await stored.json()) as { id: string; size: number };
  expect(size).toBe(mib);
  expect((await fs.stat(path.join(data, id))).size).toBe(mib);
  const large = await upload(mib + 1);
  expect(large.status).toBe(413);
  expect(large.headers.get('content-type')).toContain('application/json');
  expect(await large.json()).toEqual({
    error: { code: 'BODY_TOO_LARGE', message: expect.stringContaining('1 MiB') },
  });
  expect((await fs.readdir(data)).sort()).toEqual([id, id + '.json']);
  expect((await fetch(files + '/' + id, { method: 'DELETE', headers: auth })).status).toBe(204);
  expect(await fs.readdir(data)).toEqual([]);
});

it('counts actual bytes for chunked uploads and decompressed bytes for encoded requests', async () => {
  const { files, data } = await serve();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.alloc(mib));
      controller.enqueue(Buffer.of(1));
      controller.close();
    },
  });
  const chunked: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: media,
    body: stream,
    duplex: 'half',
  };
  const compressed = {
    method: 'POST',
    headers: { ...media, 'content-encoding': 'gzip' },
    body: gzipSync(Buffer.alloc(mib + 1)),
  };
  for (const request of [chunked, compressed]) {
    const result = await fetch(files, request);
    expect(result.status).toBe(413);
    expect(await result.json()).toMatchObject({
      error: { code: 'BODY_TOO_LARGE', message: expect.stringContaining('1 MiB') },
    });
    expect(await fs.readdir(data)).toEqual([]);
  }
});

it('rejects an oversized Content-Length after auth without waiting for the body', async () => {
  const { files, data } = await serve();
  const headersOnly = (authorization: string) =>
    new Promise<number | undefined>((resolve, reject) => {
      const request = http.request(
        files,
        {
          method: 'POST',
          headers: { ...media, authorization, 'content-length': mib + 1 },
          agent: false,
          signal: AbortSignal.timeout(2500),
        },
        response => {
          response.resume();
          response.on('end', () => resolve(response.statusCode));
        },
      );
      request.on('error', reject);
      request.flushHeaders();
    });
  expect(await headersOnly('Bearer invalid')).toBe(401);
  expect(await headersOnly(auth.authorization)).toBe(413);
  expect(await fs.readdir(data)).toEqual([]);
});

it('authenticates even mislabeled JSON before parsing or checking the file limit', async () => {
  const { files } = await serve();
  for (const [type, body] of [
    ['application/json', '{'],
    ['video/mp4', 'x'.repeat(mib + 1)],
  ] as const) {
    const result = await fetch(files + '/?kind=demo', {
      method: 'POST',
      headers: { 'content-type': type },
      body,
    });
    expect(result.status).toBe(401);
    expect(await result.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  }
});

it('keeps larger Agent transfers and engine JSON on their own limits', async () => {
  const { base } = await serve();
  const result = await fetch(base + '/agent/files', {
    method: 'POST',
    headers: media,
    body: Buffer.alloc(mib + 1),
  });
  expect(result.status).toBe(200);
  const { fileId } = (await result.json()) as { fileId: string };
  const file = await fetch(base + '/agent/files/' + fileId, { headers: auth });
  expect((await file.arrayBuffer()).byteLength).toBe(mib + 1);
  const json = await fetch(base + '/v1/images', {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'ark', prompt: 'x'.repeat(mib + 1) }),
  });
  expect(json.status).toBe(400);
  expect(await json.json()).toMatchObject({ error: { code: 'PROVIDER_OFF' } });
});

it('applies to personal tokens while keeping project media and film sharing independent', async () => {
  const personal = { authorization: 'Bearer fo_pat_fixture' };
  const { files, data, base } = await serve('1', async (url, init) => {
    if (
      url === 'http://accounts.test/me' &&
      new Headers(init.headers).get('authorization') === personal.authorization
    )
      return Response.json({ id: 7 });
    if (url === 'http://accounts.test/shares') {
      const form = await new Request(url, init).formData();
      return Response.json({ size: (form.get('film') as File).size }, { status: 201 });
    }
    throw new Error('Unexpected account request');
  });
  const picture = {
    method: 'POST',
    headers: { ...media, ...personal },
    body: Buffer.alloc(mib + 1),
  };
  expect((await fetch(files, picture)).status).toBe(413);
  expect(await fs.readdir(data)).toEqual([]);
  const project = await fetch(base + '/v1/projects', {
    method: 'POST',
    headers: { ...personal, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Test' }),
  });
  expect(project.status).toBe(201);
  const { id } = (await project.json()) as { id: string };
  expect((await fetch(base + '/v1/projects/' + id + '/media', picture)).status).toBe(201);
  const body = new FormData();
  body.append('film', new Blob([picture.body], { type: 'video/mp4' }), 'test.mp4');
  const share = await fetch(base + '/account/shares', { method: 'POST', headers: personal, body });
  expect(share.status).toBe(201);
  expect(await share.json()).toEqual({ size: mib + 1 });
});
