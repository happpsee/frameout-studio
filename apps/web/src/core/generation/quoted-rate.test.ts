import { afterEach, expect, it, vi } from 'vitest';
import {
  login,
  refreshAccount,
  resetAccountForTests,
  setSource,
  setAccountVideo,
  sourced,
} from '../../shell/settings/account';
import { defaults } from '../../shell/settings/preferences';
import type { Card } from '../../types';
import { preferenceOnly } from '../project/project';
import { comparisonModels } from '../storyboard/model-comparison';
import { approveConnections } from './template-billing';
import { createWorkflow } from './workflow';

const config = { ...defaults('ark'), key: 'own' };
const profile = (model_markup?: number) => ({
  email: 'fixture@example.test',
  balance_fen: 500,
  model_markup,
});

async function signIn(model_markup?: number) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ token: 'session', account: profile(model_markup) })),
  );
  await login('fixture@example.test', 'fake', false);
  setSource('image', 'account');
  setSource('video', 'account');
  setSource('director', 'account');
}

afterEach(() => {
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it('keeps the rate on an approved connection and never writes it into preferences', async () => {
  await signIn(1.5);
  for (const kind of ['image', 'video', 'director'] as const) {
    const paid = sourced(config, kind);
    expect(paid.quotedMarkup).toBe(1.5);
    expect(preferenceOnly(paid)).not.toHaveProperty('quotedMarkup');
  }
  setAccountVideo('dashscope');
  expect(sourced(config, 'video').quotedMarkup).toBe(1.5);
  const rows = comparisonModels(config, [{ kind: 'image', id: 'frame' } as Card]);
  expect(rows.every(model => model.variants[0].config.quotedMarkup === 1.5)).toBe(true);
  setSource('image', 'own');
  expect(sourced(config, 'image').quotedMarkup).toBeUndefined();
});

it('does not silently switch a confirmed template to a newly refreshed quote', async () => {
  await signIn(1.25);
  const run = { ...createWorkflow('first\nsecond', false, config), templateName: 'test' };
  const check = approveConnections(run, config);
  expect(check(run.steps[0], config)?.quotedMarkup).toBe(1.25);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(profile(2))),
  );
  await refreshAccount();
  expect(check(run.steps[1], config)).toBeUndefined();
  expect(approveConnections(run, config)(run.steps[1], config)?.quotedMarkup).toBe(2);
});

it('does not invent a quote for legacy accounts', async () => {
  await signIn();
  expect(sourced(config, 'image').quotedMarkup).toBeUndefined();
});

it('still authorizes an existing video query while blocking a new submission after a rate change', async () => {
  await signIn(1.25);
  const run = { ...createWorkflow('first\nsecond', true, config), templateName: 'test' };
  const query = run.steps[1];
  query.outputCardId = 'submitted';
  const check = approveConnections(run, config);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(profile(2))),
  );
  await refreshAccount();
  expect(check(query, config)?.key).toBe('frameout-account:session');
  expect(check(run.steps[3], config)).toBeUndefined();
  await signIn(2);
  setSource('video', 'own');
  expect(check(query, config)).toBeUndefined();
});
