import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '@frameout/shared';
import {
  login,
  refreshAccount,
  resetAccountForTests,
  setSource,
} from '../../shell/settings/account';
import { defaults } from '../../shell/settings/preferences';
import CastSheets from '../assistant/CastSheets';
import { askDirector } from '../director/director-brain';
import { initialState } from '../project/project';
import SheetButton from './SheetButton';
import { librarySnapshot, setLookImage, type WorldLibrary } from './world-library';

vi.mock('@frameout/shared', async original => ({
  ...(await original<typeof import('@frameout/shared')>()),
  createClient: vi.fn(() => ({ generateImage: async () => ({ src: 'mock-image' }) })),
}));
vi.mock('../director/director-brain', async original => ({
  ...(await original<typeof import('../director/director-brain')>()),
  askDirector: vi.fn(),
}));
vi.mock('./world-library', async original => ({
  ...(await original<typeof import('./world-library')>()),
  librarySnapshot: vi.fn(),
  setLookImage: vi.fn(),
}));

const library: WorldLibrary = {
  worlds: [],
  assets: ['A', 'B'].map(id => ({
    id,
    name: id,
    kind: 'character',
    worldId: 'w',
    createdAt: 1,
    aliases: [],
    description: '',
    looks: [{ id, name: id, description: '', images: [] }],
  })),
};
const config = { ...defaults('ark'), key: 'personal' };
const asset = library.assets[0];
const prompt = JSON.stringify({ prompt: 'a sheet' });
const draw = () =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /设定图/ }));
  });

beforeEach(async () => {
  vi.mocked(librarySnapshot).mockReturnValue(library);
  vi.mocked(askDirector).mockResolvedValue(prompt);
  const profile = { email: 'first@example.test', balance_fen: 500, model_markup: 1.5 };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === 'mock-image')
      return new Response('mock', { headers: { 'Content-Type': 'image/png' } });
    if (url.endsWith('/me')) return Response.json({ ...profile, model_markup: 2 });
    if (url.endsWith('/login')) {
      const { email } = JSON.parse(String(init?.body));
      return Response.json({ token: email, account: { ...profile, email } });
    }
    throw new Error('unexpected call');
  });
  await login(profile.email, 'fake', false);
  setSource('image', 'account');
});

afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it.each(['rate', 'account', 'source'])(
  'stops before drawing if the %s changes while the director writes',
  async change => {
    vi.mocked(askDirector).mockImplementationOnce(async () => {
      if (change === 'rate') await refreshAccount();
      if (change === 'account') await login('second@example.test', 'fake', false);
      if (change === 'source') setSource('image', 'own');
      return prompt;
    });
    render(<SheetButton asset={asset} look={asset.looks[0]} config={config} model="director" />);
    await draw();
    expect(createClient).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('重新确认');
  },
);

it('keeps the original approval for the whole cast and stops before another director call', async () => {
  const cast = library.assets.map(({ id }) => ({ assetId: id, lookId: id }));
  const project = { ...initialState(), world: { id: 'w', cast } };
  vi.mocked(setLookImage).mockImplementationOnce(refreshAccount);
  render(
    <CastSheets
      project={project}
      library={library}
      config={config}
      model="director"
      onSkip={vi.fn()}
    />,
  );
  await draw();
  expect(askDirector).toHaveBeenCalledOnce();
  expect(createClient).toHaveBeenCalledOnce();
  expect(vi.mocked(createClient).mock.calls[0][0]?.quotedMarkup).toBe(1.5);
  expect(setLookImage).toHaveBeenCalledOnce();
  expect(screen.getByRole('alert').textContent).toContain('重新确认');
});

it('ignores unrelated account refreshes when using personal keys', async () => {
  setSource('image', 'own');
  vi.mocked(askDirector).mockImplementationOnce(async () => {
    await refreshAccount();
    return prompt;
  });
  render(<SheetButton asset={asset} look={asset.looks[0]} config={config} model="director" />);
  await draw();
  expect(setLookImage).toHaveBeenCalledOnce();
  expect(vi.mocked(createClient).mock.calls[0][0]?.quotedMarkup).toBeUndefined();
});
