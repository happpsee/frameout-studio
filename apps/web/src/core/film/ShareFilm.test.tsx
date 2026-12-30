import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useLocaleWithoutPage } from '../../i18n';
import { register } from '../../shell/settings/account';
import FilmShares from '../../shell/settings/FilmShares';
import ShareFilm from './ShareFilm';

const link = {
  id: 'a'.repeat(32),
  title: '海上',
  url: 'https://watch.test/s/' + 'a'.repeat(32),
  created_at: '2026-01-01T00:00:00Z',
};
const card = {
  id: 'a',
  x: 0,
  y: 0,
  name: '女主角',
  src: 'blob:card',
  kind: 'image' as const,
  role: 'character' as const,
  prompt: 'private prompt',
};
const film = {
  title: '片名',
  cards: [card],
  shots: [],
  blob: new Blob(['movie'], { type: 'video/mp4' }),
};
afterEach(() => {
  cleanup();
  useLocaleWithoutPage('zh-CN');
  vi.unstubAllGlobals();
});

it('only uploads the exported film and explicitly chosen fields, then revokes the link', async () => {
  const user = userEvent.setup();
  const post = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/register'))
      return Response.json({ token: 'session', account: { email: 'test@x.co', balance_fen: 0 } });
    if (url.endsWith('/policy')) return Response.json({ enabled: true, max_days: null });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json(link, { status: 201 });
  });
  vi.stubGlobal('fetch', post);
  await register('test@x.co', 'password', false);
  render(<ShareFilm {...film} />);
  await user.click(screen.getByText('分享成片'));
  const title = await screen.findByLabelText('标题');
  await user.clear(title);
  await user.type(title, link.title);
  expect(screen.getByRole('button', { name: card.name }).getAttribute('aria-pressed')).toBe(
    'false',
  );
  expect(post).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole('button', { name: '上传并生成链接' }));
  expect((await screen.findByRole('link')).getAttribute('href')).toBe(link.url);
  const [url, init] = post.mock.calls[2];
  expect(url).toBe('/api/account/shares');
  expect(init.headers).toEqual({ Authorization: 'Bearer session' });
  const form = init.body as FormData;
  expect([...form.keys()]).toEqual(['title', 'description', 'film']);
  expect(form.get('title')).toBe('海上');
  expect((form.get('film') as File).size).toBe(film.blob.size);
  await user.click(screen.getByRole('button', { name: '撤回分享' }));
  expect(post).toHaveBeenCalledTimes(3);
  await user.click(screen.getByRole('button', { name: '确认撤回' }));
  expect(await screen.findByText('已撤回分享')).toBeTruthy();
  expect(post.mock.calls[3][0]).toBe('/api/account/shares/' + link.id);
});

it('finds and revokes active links after closing the export dialog', async () => {
  const user = userEvent.setup();
  const request = vi.fn(async (_url: string, init: RequestInit) =>
    init.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : Response.json({ enabled: true, shares: [link] }),
  );
  vi.stubGlobal('fetch', request);
  render(<FilmShares />);
  expect(request).not.toHaveBeenCalled();
  await user.click(screen.getByText('我的成片分享'));
  expect((await screen.findByRole('link')).getAttribute('href')).toBe(link.url);
  await user.click(screen.getByRole('button', { name: '撤回分享' }));
  await user.click(screen.getByRole('button', { name: '确认撤回' }));
  expect(await screen.findByText('暂无有效的分享链接')).toBeTruthy();
});

async function openWithPolicy(responses: Response[], size = film.blob.size) {
  const user = userEvent.setup();
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/register'))
      return Response.json({ token: 'session', account: { email: 'test@x.co', balance_fen: 0 } });
    if (init.method === 'POST' && !responses.length) return Response.json(link, { status: 201 });
    return responses.shift() ?? new Response(null, { status: 503 });
  });
  vi.stubGlobal('fetch', request);
  await register('test@x.co', 'password', false);
  const blob = film.blob.slice(0, film.blob.size, 'video/mp4');
  Object.defineProperty(blob, 'size', { value: size });
  render(<ShareFilm {...film} blob={blob} />);
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(screen.getByText(/分享成片|Share film/));
  return { user, request };
}

it('checks availability before loading pictures, retries and refuses to upload while disabled', async () => {
  const { user, request } = await openWithPolicy([
    new Response(null, { status: 503 }),
    Response.json({ enabled: false, max_days: 7 }),
  ]);
  const retry = await screen.findByRole('button', { name: '重试' });
  expect(request.mock.calls[1][0]).toBe('/api/account/shares/policy');
  expect(request.mock.calls[1][1].body).toBeUndefined();
  expect(document.querySelector('img')).toBeNull();
  await user.click(retry);
  expect(await screen.findByText(/成片分享暂不可用/)).toBeTruthy();
  expect(screen.queryByLabelText('标题')).toBeNull();
  expect(document.querySelector('img')).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

it('offers a shorter lifetime and sends only the validated whole number of days', async () => {
  const { user, request } = await openWithPolicy([Response.json({ enabled: true, max_days: 7 })]);
  const days = await screen.findByLabelText('有效期（天）');
  const upload = screen.getByRole('button', { name: '上传并生成链接' }) as HTMLButtonElement;
  for (const value of ['0', '1.5', '8', '1e1', '+2']) {
    await user.clear(days);
    await user.type(days, value);
    expect(upload.disabled).toBe(true);
  }
  expect(request).toHaveBeenCalledTimes(2);
  await user.clear(days);
  await user.type(days, '2');
  await user.click(upload);
  await screen.findByRole('link');
  expect((request.mock.calls[2][1].body as FormData).get('expires_in_days')).toBe('2');
});

it.each([404, 405])(
  'keeps sharing on older servers (%s) without promising a lifetime',
  async status => {
    const { user, request } = await openWithPolicy([
      new Response(null, { status }),
      Response.json({ enabled: true, shares: [] }),
    ]);
    const upload = await screen.findByRole('button', { name: '上传并生成链接' });
    expect(screen.queryByLabelText('有效期（天）')).toBeNull();
    expect(request.mock.calls[2][0]).toBe('/api/account/shares');
    await user.click(upload);
    await screen.findByRole('link');
    expect((request.mock.calls[3][1].body as FormData).has('expires_in_days')).toBe(false);
  },
);

it('does not offer an unlimited upload on a malformed policy response', async () => {
  await openWithPolicy([Response.json({ enabled: true, max_days: 0 })]);
  expect(await screen.findByRole('button', { name: '重试' })).toBeTruthy();
  expect(screen.queryByLabelText('标题')).toBeNull();
});

it('retains the fields when the server shortens the lifetime and never retries a publish on its own', async () => {
  const { user, request } = await openWithPolicy([
    Response.json({ enabled: true, max_days: 7 }),
    Response.json({ error: { code: 'SHARE_LIFETIME' } }, { status: 422 }),
    Response.json({ enabled: true, max_days: 2 }),
  ]);
  const name = await screen.findByLabelText('标题');
  await user.clear(name);
  await user.type(name, '预告片');
  await user.click(screen.getByRole('button', { name: '上传并生成链接' }));
  await screen.findByText(/分享设置已变更/);
  expect((screen.getByLabelText('标题') as HTMLInputElement).value).toBe('预告片');
  expect((screen.getByLabelText('有效期（天）') as HTMLInputElement).placeholder).toBe('2');
  expect((request.mock.calls[2][1].body as FormData).get('expires_in_days')).toBe('7');
  expect(request).toHaveBeenCalledTimes(4);
  expect(request.mock.calls[3][0]).toBe('/api/account/shares/policy');
});

const mib = 1024 * 1024;
const policy = (bytes: unknown) =>
  Response.json({ enabled: true, max_days: null, max_film_bytes: bytes });

it('reports paused sharing before asking someone to re-export an oversized film', async () => {
  const { request } = await openWithPolicy(
    [Response.json({ enabled: false, max_days: null, max_film_bytes: mib })],
    250 * mib + 1,
  );
  expect(await screen.findByText(/成片分享暂不可用/)).toBeTruthy();
  expect(screen.queryByText(/重新导出/)).toBeNull();
  expect(document.querySelector('img')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([0, -1, mib + 1, 251 * mib, 1.25, '1048576', null])(
  'refuses malformed max_film_bytes=%s before reading images or uploading',
  async size => {
    const { request } = await openWithPolicy([policy(size)]);
    expect(await screen.findByText(/无法读取分享设置/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '上传并生成链接' })).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it('applies the old 250 MiB ceiling when a policy predates the size field', async () => {
  const { request } = await openWithPolicy(
    [Response.json({ enabled: true, max_days: 7 })],
    250 * mib + 1,
  );
  expect(await screen.findByText(/250 MiB.*重新导出/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  expect(document.querySelector('img')).toBeNull();
});

it('shows the active limit and permits an exact fit', async () => {
  const { user, request } = await openWithPolicy([policy(mib)], mib);
  expect(await screen.findByText(/成片上限 1 MiB/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '上传并生成链接' }));
  await screen.findByRole('link');
  expect(request).toHaveBeenCalledTimes(3);
});

it('stops a film one byte over the limit before reading images, and allows an explicit refresh', async () => {
  useLocaleWithoutPage('en');
  const { user, request } = await openWithPolicy([policy(mib), policy(2 * mib)], mib + 1);
  expect(await screen.findByText(/1 MiB.*1 B/)).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Upload and create link' })).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByText(/Film limit 2 MiB/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[2][0]).toBe('/api/account/shares/policy');
});

it('refreshes a lowered limit on 413 without retrying or losing the title', async () => {
  const { user, request } = await openWithPolicy(
    [
      policy(2 * mib),
      Response.json({ error: { code: 'SHARE_TOO_LARGE' } }, { status: 413 }),
      policy(mib),
      policy(2 * mib),
    ],
    mib + 1,
  );
  const title = await screen.findByLabelText('标题');
  await user.clear(title);
  await user.type(title, '初稿');
  await user.click(screen.getByRole('button', { name: '上传并生成链接' }));
  expect(await screen.findByText(/1 MiB.*重新导出/)).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
  expect(request).toHaveBeenCalledTimes(4);
  expect(request.mock.calls[3][0]).toBe('/api/account/shares/policy');
  await user.click(screen.getByRole('button', { name: '重新检查' }));
  expect(((await screen.findByLabelText('标题')) as HTMLInputElement).value).toBe('初稿');
  expect(request).toHaveBeenCalledTimes(5);
});
