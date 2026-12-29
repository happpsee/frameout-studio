// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Card } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import { initialState, restoreProject, serializeProject } from '../project/project';
import {
  captureTemplate,
  instantiateTemplate,
  loadTemplates,
  storeTemplates,
  templatePrice,
} from './workflow-templates';
import { nextStep } from './workflow';
import { resolveStepInputs } from './workflow-inputs';

const config = { ...defaults('ark'), key: 'never-store_this_key' };
const image = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  name: id,
  x: 0,
  y: 0,
  kind: 'image',
  src: 'https://media.example/' + id,
  ...extra,
});
const shot = image('original-shot-id', {
  name: '夜景',
  provider: 'ark',
  model: config.imageModel,
  size: '1K',
  prompt: '雨天\n\n在路口',
  referenceIds: ['outside-id'],
  textIds: ['text-id'],
});
const video = image('original-video-id', {
  name: '推进',
  kind: 'video',
  provider: 'ark',
  sourceId: shot.id,
  job: {
    id: 'original-paid-job',
    provider: 'ark',
    prompt: '推进',
    status: 'succeeded',
    config: { ...config, duration: 7 },
  },
});
beforeEach(() => localStorage.clear());

describe('local reusable workflows', () => {
  it('rebinds external inputs across projects, detaches note text, and preserves output dependencies and model settings', async () => {
    const original = {
      ...initialState(),
      cards: [video, image('outside-id', { name: '旧演员' }), shot],
      notes: [{ id: 'text-id', title: '天气', text: '雨天', kind: 'text' as const, x: 0, y: 0 }],
    };
    const template = captureTemplate('角色登场', original, [video.id, shot.id], config);
    await storeTemplates([template]);
    expect(loadTemplates()).toEqual([template]);
    for (const secret of [
      config.key,
      'original-shot-id',
      'outside-id',
      'original-paid-job',
      'media.example',
      '雨天',
    ]) {
      expect(JSON.stringify(loadTemplates())).not.toContain(secret);
    }
    const target = {
      ...initialState(),
      cards: [image('new-actor')],
      notes: [{ id: 'new-note', title: '天气', text: '晴天', kind: 'text' as const, x: 0, y: 0 }],
    };
    const bindings = Object.fromEntries(
      template.slots.map(slot => [slot.id, slot.kind === 'note' ? 'new-note' : 'new-actor']),
    );
    const workflow = instantiateTemplate(template, bindings, {}, target);
    expect(workflow.steps.map(step => step.mode)).toEqual(['image', 'video']);
    expect(workflow.steps[0]).toMatchObject({
      prompt: '晴天\n\n在路口',
      config: { imageSize: '1K' },
      inputs: [{ source: 'card', id: 'new-actor' }],
    });
    expect(workflow.steps[1]).toMatchObject({
      config: { duration: 7 },
      inputs: [{ source: 'step', id: workflow.steps[0].id }],
    });
    expect(resolveStepInputs(workflow.steps[0], workflow, target).references?.[0].id).toBe(
      'new-actor',
    );
    expect(templatePrice(workflow.steps)).toContain('¥10.87');
    expect(nextStep(workflow)).toBe(workflow.steps[0]);
    workflow.steps[0].status = 'succeeded';
    workflow.steps[0].outputCardId = 'fresh-output';
    target.cards.push(image('fresh-output'));
    const revived = restoreProject(serializeProject({ ...target, workflow })).workflow!;
    expect(nextStep(revived)?.id).toBe(workflow.steps[1].id);
    expect(resolveStepInputs(revived.steps[1], revived, target).firstFrame?.id).toBe(
      'fresh-output',
    );
    expect(() => instantiateTemplate(template, {}, {}, target)).toThrow('请选择输入');
  });

  it('waits for all upstream image results and refuses cycles or lost inputs', () => {
    const first = image('a', { prompt: '场景', provider: 'ark' });
    const second = image('b', { prompt: '人物', provider: 'ark' });
    const third = image('c', { prompt: '合照', provider: 'ark', referenceIds: ['b', 'a'] });
    const project = { ...initialState(), cards: [third, first, second] };
    const template = captureTemplate('合成', project, ['a', 'b', 'c'], config);
    const workflow = instantiateTemplate(template, {}, {}, project);
    workflow.steps[0].status = 'succeeded';
    expect(nextStep(workflow)).toBe(workflow.steps[1]);
    workflow.steps[1].status = 'succeeded';
    expect(nextStep(workflow)).toBe(workflow.steps[2]);
    expect(() => resolveStepInputs(workflow.steps[2], workflow, project)).toThrow('输入素材不可用');
    first.referenceIds = ['c'];
    expect(() => captureTemplate('环', project, ['a', 'b', 'c'], config)).toThrow('循环依赖');
  });
});

it('treats an explicitly marked generated card as a new slot and skips its generation', () => {
  const original = { ...initialState(), cards: [shot, video] };
  const template = captureTemplate('换角色', original, [shot.id, video.id], config, [shot.id]);
  expect(template.steps).toHaveLength(1);
  expect(template.steps[0].mode).toBe('video');
  expect(template.slots.map(s => s.name)).toEqual(['夜景']);
  expect(JSON.stringify(template)).not.toContain(shot.id);
  const target = { ...initialState(), cards: [image('new-role')] };
  const run = instantiateTemplate(template, { [template.slots[0].id]: 'new-role' }, {}, target);
  expect(resolveStepInputs(run.steps[0], run, target).firstFrame?.id).toBe('new-role');
  expect(() => captureTemplate('no steps', original, [shot.id], config, [shot.id])).toThrow();
});
