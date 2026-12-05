// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, waitFor, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { produce } from 'immer';
import type { Card, ProjectState } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import { initialState, restoreProject, serializeProject } from '../project/project';
import { encodeReference } from '../generation/consistency';
import DirectorDialog from './DirectorDialog';
import { directorContext, directorNotes } from './session';

vi.mock('../generation/consistency', async original => ({
  ...(await original<typeof import('../generation/consistency')>()),
  encodeReference: vi.fn(),
}));
const card: Card = { id: 'selected', x: 0, y: 10, name: '街角', kind: 'image', src: 'blob:local' };
const video: Card = { ...card, id: 'video', kind: 'video', name: '街景视频' };
function setup(key = 'test-key') {
  let current: ProjectState = { ...initialState(), cards: [card, video] };
  function Harness() {
    const [project, setProject] = useState(current);
    return (
      <DirectorDialog
        project={project}
        update={recipe => {
          current = produce(current, recipe);
          setProject(current);
        }}
        config={{ ...defaults('ark'), key }}
        cards={[card, video]}
        onClose={() => {}}
        onSettings={() => {}}
      />
    );
  }
  render(<Harness />);
  return () => current;
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('canvas director', () => {
  it('sends selected frames, continues by text, and saves replies as canvas notes and portable history', async () => {
    const jpeg = 'data:image/jpeg;base64,YQ==';
    vi.mocked(encodeReference).mockResolvedValue(jpeg);
    const fetchImpl = vi
      .fn()
      .mockImplementation(async () =>
        Response.json({ choices: [{ message: { content: '主体向左移动。' } }] }),
      );
    vi.stubGlobal('fetch', fetchImpl);
    const state = setup();
    fireEvent.change(screen.getByRole('textbox', { name: /对话模型/ }), {
      target: { value: 'my-vision' },
    });
    fireEvent.click(screen.getByRole('button', { name: '点评所选画面' }));
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('主体向左移动。');
    expect(encodeReference).toHaveBeenCalledTimes(1);
    const first = JSON.parse(fetchImpl.mock.calls[0][1].body).body;
    expect(first.messages.at(-1).content[0].text).toContain(video.name);
    expect(first.messages.at(-1).content[1].image_url.url).toBe(jpeg);
    fireEvent.click(screen.getByRole('button', { name: '存为画布笔记' }));
    expect(state().notes?.[0]).toMatchObject({ text: '主体向左移动。', x: 310 });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByRole('textbox', { name: '导演问题' }), {
      target: { value: '怎么调整光线？' },
    });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByRole('heading', { name: '怎么调整光线？' });
    const second = JSON.parse(fetchImpl.mock.calls[1][1].body).body;
    expect(second.messages[2]).toMatchObject({ role: 'assistant', content: '主体向左移动。' });
    expect(typeof second.messages.at(-1).content).toBe('string');
    expect(JSON.stringify(second)).not.toContain(jpeg);
    const saved = serializeProject(state());
    expect(JSON.stringify(saved.director)).not.toMatch(/test-key|base64|blob:local/);
    expect(restoreProject(saved).director).toEqual(state().director);
  });
  it('maps grounded critique regions to the right image and carries editing prompts into notes and project backups', async () => {
    vi.mocked(encodeReference).mockResolvedValue('data:image/jpeg;base64,YQ==');
    const valid = {
      image: 1,
      x: 10,
      y: 20,
      width: 30,
      height: 40,
      issue: '背景灯抢眼',
      prompt: '压暗画面左上角的路灯，保留人物曝光。',
    };
    const response = JSON.stringify({
      summary: '降低背景反差。',
      regions: [valid, { ...valid, image: 2 }, { ...valid, width: 200 }],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: response } }] })),
    );
    const state = setup();
    fireEvent.change(screen.getByRole('textbox', { name: /对话模型/ }), {
      target: { value: 'visual' },
    });
    fireEvent.click(screen.getByRole('button', { name: '点评所选画面' }));
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByRole('img', { name: '街角 · 模型标注区域' });
    expect(screen.getAllByRole('button', { name: '复制提示词' })).toHaveLength(1);
    const turn = restoreProject(serializeProject(state())).director?.turns[0];
    expect(turn?.regions).toHaveLength(1);
    expect(turn?.regions?.[0]).toMatchObject({
      cardId: card.id,
      x: 10,
      width: 30,
      prompt: valid.prompt,
    });
    fireEvent.click(screen.getByRole('button', { name: '存为画布笔记' }));
    expect(state().notes?.[0].text).toContain(valid.prompt);
  });
  it('shows configuration when there is no key and keeps unanswered questions on a rejected model', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: { message: 'model unsupported' } }, { status: 400 }),
      );
    vi.stubGlobal('fetch', fetchImpl);
    setup('');
    expect(screen.getByText(/请先在 API 设置/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(true);
    cleanup();
    const state = setup();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByRole('textbox', { name: /对话模型/ }), {
      target: { value: 'unknown' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: '导演问题' }), {
      target: { value: '画面如何？' },
    });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText(/model unsupported/);
    expect(screen.getByDisplayValue('画面如何？')).toBeTruthy();
    expect(state().director?.turns ?? []).toEqual([]);
    expect(restoreProject(initialState()).director).toBeUndefined();
  });
  it('ignores a cancelled reply that arrives after a successful retry', async () => {
    let delayed!: (r: Response) => void;
    const old = new Promise<Response>(resolve => {
      delayed = resolve;
    });
    const fetchImpl = vi
      .fn()
      .mockReturnValueOnce(old)
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '第二轮回复' } }] }));
    vi.stubGlobal('fetch', fetchImpl);
    const state = setup();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByRole('textbox', { name: /对话模型/ }), {
      target: { value: 'chat' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: '导演问题' }), {
      target: { value: '问题' },
    });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '停止等待' }));
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('第二轮回复');
    await act(async () => {
      delayed(Response.json({ choices: [{ message: { content: '过期回复' } }] }));
      await old;
    });
    expect(state().director?.turns.map(t => t.answer)).toEqual(['第二轮回复']);
  });
  it('ignores unavailable media and preserves the complete text of longer replies across notes', () => {
    const unavailable = { ...card, missingMedia: true };
    expect(directorContext([unavailable, video], undefined, true).images).toEqual([]);
    const project = initialState();
    const answer = '长'.repeat(9600);
    directorNotes(project, {
      id: 'reply',
      provider: 'openai',
      model: 'm',
      question: '分析',
      context: '',
      answer,
    });
    expect(project.notes?.map(n => n.text).join('')).toBe(answer);
    expect(project.notes?.[0].x).not.toBe(project.notes?.[1].x);
  });
});
