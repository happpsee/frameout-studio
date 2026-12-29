import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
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
  vi.unstubAllGlobals();
});

it('only uploads the exported film and explicitly chosen fields, then revokes the link', async () => {
  const user = userEvent.setup();
  const post = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/register'))
      return Response.json({ token: 'session', account: { email: 'test@x.co', balance_fen: 0 } });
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
  expect(post).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: '上传并生成链接' }));
  expect((await screen.findByRole('link')).getAttribute('href')).toBe(link.url);
  const [url, init] = post.mock.calls[1];
  expect(url).toBe('/api/account/shares');
  expect(init.headers).toEqual({ Authorization: 'Bearer session' });
  const form = init.body as FormData;
  expect([...form.keys()]).toEqual(['title', 'description', 'film']);
  expect(form.get('title')).toBe('海上');
  expect((form.get('film') as File).size).toBe(film.blob.size);
  await user.click(screen.getByRole('button', { name: '撤回分享' }));
  expect(post).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole('button', { name: '确认撤回' }));
  expect(await screen.findByText('已撤回分享')).toBeTruthy();
  expect(post.mock.calls[2][0]).toBe('/api/account/shares/' + link.id);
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
