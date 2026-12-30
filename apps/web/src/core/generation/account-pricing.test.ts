// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  login,
  logout,
  refreshAccount,
  resetAccountForTests,
  setSource,
} from '../../shell/settings/account';
import { defaults } from '../../shell/settings/preferences';
import { initialState } from '../project/project';
import { inspectBatch } from './batch-check';
import { quote } from './pricing';
import { createWorkflow } from './workflow';

const config = { ...defaults('ark'), imageSize: '2K', resolution: '720p', duration: 5 };
const profile = (model_markup?: unknown) => ({
  email: 'demo@example.test',
  balance_fen: 200,
  model_markup,
});
const signIn = (modelMarkup?: unknown, token = 'first') =>
  Response.json({ token, account: profile(modelMarkup) });

afterEach(() => {
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it('applies the balance price per call for images, videos, templates and the batch cap', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => signIn(1.5)),
  );
  await login('demo@example.test', 'fake', false);
  setSource('image', 'account');
  expect(quote(config, 'image')).toBe(0.9);
  expect(quote(config, 'video')).toBe(7.55);
  setSource('video', 'account');
  expect(quote(config, 'video')).toBe(11.33);
  const run = createWorkflow('a\nb', false, config);
  run.budgetYuan = 1.4;
  for (const template of [false, true]) {
    if (template) {
      run.templateName = 'demo';
      for (const step of run.steps) step.config = run.config;
    }
    expect(inspectBatch(run, initialState())).toMatchObject({
      known: 1.8,
      issues: [expect.stringContaining('超过本批限额')],
    });
  }
  setSource('image', 'own');
  expect(quote(config, 'image')).toBe(0.6);
  expect(inspectBatch(run, initialState())).toMatchObject({ known: 1.2, issues: [] });
});

it('treats missing or invalid account pricing as unknown and refuses a capped batch', async () => {
  setSource('image', 'account');
  expect(quote(config, 'image')).toBeNull();
  const run = createWorkflow('a', false, config);
  run.budgetYuan = 1;
  for (const markup of [undefined, null, 0, 0.99, '2']) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => signIn(markup)),
    );
    await login('demo@example.test', 'fake', false);
    expect(quote(config, 'image')).toBeNull();
    expect(inspectBatch(run, initialState())).toMatchObject({
      unknown: 1,
      issues: [expect.stringContaining('暂无报价')],
    });
  }
});

it('refreshes the current price and discards late responses from an earlier sign-in', async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => {
    finish = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(signIn(1.5))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(signIn(undefined, 'second'))
      .mockResolvedValueOnce(Response.json(profile(2)))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json(profile(1)))
      .mockResolvedValueOnce(Response.json({})),
  );
  setSource('image', 'account');
  await login('demo@example.test', 'fake', false);
  const old = refreshAccount();
  await login('other@example.test', 'fake', false);
  finish(Response.json(profile(3)));
  await old;
  expect(quote(config, 'image')).toBeNull();
  await refreshAccount();
  expect(quote(config, 'image')).toBe(1.2);
  await refreshAccount();
  expect(quote(config, 'image')).toBeNull();
  await refreshAccount();
  expect(quote(config, 'image')).toBe(0.6);
  await logout();
  expect(quote(config, 'image')).toBeNull();
});
