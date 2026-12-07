import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createSettings, readApiTokens } from './config.ts';
import type { FetchImpl } from './relay.ts';

const ANN = 'fo_pat_ann_token';
const BO = 'fo_pat_bo_token';
const OPERATOR = 'o'.repeat(32);
// The account backend knows two people by their personal tokens.
const accounts: FetchImpl = async (url, init) => {
  const auth = (init?.headers as Record<string, string>).authorization;
  if (String(url).endsWith('/me') && auth === `Bearer ${ANN}`) return Response.json({ id: 1 });
  if (String(url).endsWith('/me') && auth === `Bearer ${BO}`) return Response.json({ id: 2 });
  return Response.json({ error: { code: 'SIGN_IN_REQUIRED' } }, { status: 401 });
};

it('lets a person’s own token read and edit their projects, and no one else’s', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-projects-'));
  const settings = createSettings({
    tasksDirectory: path.join(dir, 'tasks'),
    storageDirectory: path.join(dir, 'storage'),
    accountApi: { url: 'http://api.internal', token: 'internal' },
    apiTokens: readApiTokens(`ops:${OPERATOR}`),
  });
  const server = http.createServer(createApp(settings, { fetch: accounts }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
  type Reply = Omit<Response, 'json'> & { json(): Promise<any> };
  const as = (token: string, method: string, route: string, body?: unknown): Promise<Reply> =>
    fetch(base + route, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    expect((await as(OPERATOR, 'GET', '/projects')).status).toBe(403);
    const made = await (await as(ANN, 'POST', '/projects', { title: '雨夜码头' })).json();
    expect((await (await as(ANN, 'GET', '/projects')).json()).projects[0].title).toBe('雨夜码头');
    expect((await as(BO, 'GET', `/projects/${made.id}`)).status).toBe(404);

    const edit = { operations: [{ op: 'add_note', title: '剧本', text: '她在码头等船。' }] };
    expect((await as(ANN, 'PATCH', `/projects/${made.id}`, edit)).status).toBe(409);
    const edited = await as(ANN, 'PATCH', `/projects/${made.id}`, {
      ...edit,
      version: made.version,
    });
    expect(edited.status).toBe(200);
    const picture = await fetch(`${base}/projects/${made.id}/media?name=海报`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ANN}`, 'content-type': 'image/png' },
      body: Buffer.from('png bytes'),
    });
    const { cardId } = (await picture.json()) as { cardId: string };

    const project = await (await as(ANN, 'GET', `/projects/${made.id}`)).json();
    expect(project.notes[0].text).toBe('她在码头等船。');
    const card = project.cards.find((item: { id: string }) => item.id === cardId);
    expect(card).toMatchObject({ name: '海报', kind: 'image' });
    expect(card.missingMedia).toBeUndefined();
    // Stored as the page stores it, so the studio opens it as usual.
    const stored = path.join(dir, 'storage/users/1');
    const media = (await fs.readdir(stored)).find(name => name.startsWith('media-'))!;
    expect((await fs.readFile(path.join(stored, media))).toString()).toBe('\x09image/pngpng bytes');
    const index = JSON.parse(await fs.readFile(path.join(stored, 'frameout-projects-v1'), 'utf8'));
    expect(index.projects[0].cardCount).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
