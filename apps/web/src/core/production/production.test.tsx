// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { produce } from 'immer';
import type { ProjectState } from '../../types';
import { defaults } from '../../shell/settings/preferences';
import { initialState, restoreProject, serializeProject } from '../project/project';
import type { useWorkflow } from '../generation/useWorkflow';
import { boardLine } from '../storyboard/input-versions';
import { createWorkflow } from '../generation/workflow';
import { breakDown, shotPrompt } from './breakdown';
import { blankBook, cleanScript, saveScriptVersion } from './book';
import { compareScripts, restoreScriptField } from './review';
import ProductionEntry from './ProductionEntry';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});
afterEach(cleanup);
describe('script production', () => {
  it('keeps chapters, splits to target duration and detects spoken dialogue', () => {
    const episodes = breakDown(
      '第一章 港口\n海风吹过。灯亮了。\n林舟：“出发吧！”\nChapter II\nClouds gather. Rain falls.',
      6,
    );
    expect(episodes.map(ep => ep.title)).toEqual(['第一章 港口', '第 2 集', 'Chapter II']);
    expect(episodes[1].shots[0]).toMatchObject({ speaker: '林舟', dialogue: '出发吧！' });
    expect(episodes[2].shots.map(s => s.action)).toEqual(['Clouds gather.', 'Rain falls.']);
    expect(() => breakDown('第一章', 60)).toThrow('正文');
  });
  it('round-trips the manuscript, ad, shots and independent revisions with the project', () => {
    const book = blankBook();
    book.script.source = '夜色降临。灯亮了。';
    book.script.episodes = breakDown(book.script.source, 60);
    book.brief = '保留瓶身标签';
    book.products = [{ id: 'p', name: '香水', description: '方瓶', imageId: 'img' }];
    const id = book.script.episodes[0].shots[0].id;
    const versions = saveScriptVersion([], '初稿', book.script);
    Object.assign(book.script.episodes[0].shots[0], { framing: '特写', productId: 'p' });
    const original = { ...initialState(), production: book, scriptVersions: versions };
    const restored = restoreProject(JSON.parse(JSON.stringify(serializeProject(original))));
    expect(restored.production).toEqual(book);
    expect(restored.scriptVersions).toEqual(versions);
    expect(compareScripts(versions[0].script, book.script)).toMatchObject([
      { field: '第 1 集 · 镜头 1 · 景别', previous: '', next: '特写' },
      { field: '第 1 集 · 镜头 1 · 关联商品', previous: '', next: 'p' },
    ]);
    expect(restored.production?.script.episodes[0].shots[0].id).toBe(id);
  });
  it('splits English punctuation and lowercase shots while keeping decimal values, titles and initials intact', () => {
    const actions = breakDown(
      'Dr. Lin meets J. Smith at the U.S. Navy lab. the dial reads 3.14. “Cut.” Lights fade. They wait... then leave.',
      60,
    )[0].shots.map(s => s.action);
    expect(actions).toEqual([
      'Dr. Lin meets J. Smith at the U.S. Navy lab.',
      'the dial reads 3.14.',
      '“Cut.”',
      'Lights fade.',
      'They wait... then leave.',
    ]);
  });
  it('round-trips lighting and ambient sound, recovers older drafts, and restores either field separately', () => {
    const script = blankBook().script;
    script.episodes = breakDown('雨滴划过车窗。', 60);
    const shot = script.episodes[0].shots[0];
    Object.assign(shot, { lighting: '霓虹背光', ambience: '远处雷声' });
    const current = cleanScript(script);
    expect(current.episodes[0].shots[0]).toMatchObject({
      lighting: '霓虹背光',
      ambience: '远处雷声',
    });
    Object.assign(current.episodes[0].shots[0], { lighting: '晨光', ambience: '鸟鸣' });
    const diffs = compareScripts(script, current);
    expect(diffs.map(c => c.field)).toEqual([
      '第 1 集 · 镜头 1 · 光线',
      '第 1 集 · 镜头 1 · 环境声',
    ]);
    restoreScriptField(current, script, diffs[0].location!);
    expect(current.episodes[0].shots[0]).toMatchObject({ lighting: '霓虹背光', ambience: '鸟鸣' });
    const line = shotPrompt(current.episodes[0].shots[0], blankBook());
    expect(line).toContain('光线：霓虹背光');
    expect(line).toContain('环境声：鸟鸣');
    const legacy = JSON.parse(JSON.stringify(script));
    delete legacy.episodes[0].shots[0].lighting;
    delete legacy.episodes[0].shots[0].ambience;
    expect(cleanScript(legacy).episodes[0].shots[0]).toMatchObject({ lighting: '', ambience: '' });
  });
  it('restores one shot field or ordering while preserving neighboring edits', () => {
    const script = blankBook().script;
    script.episodes = breakDown('风吹过街角。女孩抬头。', 60);
    const current = structuredClone(script);
    const first = current.episodes[0].shots[0];
    first.framing = '特写';
    first.motion = '跟拍';
    current.episodes[0].shots.reverse();
    const differences = compareScripts(script, current);
    restoreScriptField(current, script, differences.find(c => c.field.endsWith('景别'))!.location!);
    expect(first.framing).toBe('');
    expect(first.motion).toBe('跟拍');
    restoreScriptField(current, script, {
      kind: 'shot',
      episodeId: current.episodes[0].id,
      shotId: first.id,
      key: 'order',
    });
    expect(current.episodes[0].shots[0]).toBe(first);
    expect(first.motion).toBe('跟拍');
  });
  it('feeds the normal planner one generated image per shot and preserves real video duration and reference IDs', () => {
    const book = blankBook();
    book.brief = '傍晚光线';
    const shot = breakDown('陈：回家。', 10)[0].shots[0];
    shot.framing = '中景';
    shot.motion = '跟拍';
    const line = shotPrompt(shot, book);
    expect(line).toContain('陈说：「回家。」');
    expect(line).toContain('中景');
    expect(line).toContain('跟拍');
    expect(line).toContain('傍晚光线');
    const config = defaults('ark');
    const wf = createWorkflow(line, true, config, [{ duration: 8, references: ['img'] }]);
    expect(wf.steps[0].inputs).toEqual([{ id: 'img', source: 'card', role: 'reference' }]);
    expect(wf.steps[1]).toMatchObject({ dependsOn: wf.steps[0].id, config: { duration: 8 } });
  });
  it('restores only the script and previews the selected episode without billing', async () => {
    const user = userEvent.setup();
    const plan = vi.fn();
    const board = blankBook();
    board.script.source = '第一集\n风吹过街角。\n第二集\n小唐：终于到了。';
    board.brief = '产品保留商标';
    const initial: ProjectState = {
      ...initialState(),
      production: board,
      sequence: [{ id: 'cut', cardId: 'existing', duration: 7 }],
    };
    let last = initial;
    function Harness() {
      const [p, update] = useState(initial);
      last = p;
      return (
        <ProductionEntry
          project={p}
          update={edit => update(prev => produce(prev, edit))}
          workflow={{ plan, config: defaults('ark') } as unknown as ReturnType<typeof useWorkflow>}
          busy={false}
        />
      );
    }
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: '剧本与分镜' }));
    await user.click(screen.getByRole('button', { name: '拆成分集与镜头' }));
    await user.selectOptions(
      screen.getByLabelText('当前分集'),
      last.production!.script.episodes[1].id,
    );
    await user.click(screen.getByRole('button', { name: '剧本版本' }));
    await user.type(screen.getByLabelText('版本名'), '编剧初稿');
    await user.click(screen.getByRole('button', { name: '保存剧本版本' }));
    await user.click(screen.getByRole('button', { name: '分镜' }));
    await user.selectOptions(
      screen.getByLabelText('当前分集'),
      last.production!.script.episodes[1].id,
    );
    fireEvent.change(screen.getByLabelText('对白'), { target: { value: '改词了' } });
    await user.click(screen.getByRole('button', { name: '剧本版本' }));
    expect(within(screen.getByRole('list')).getByText('改词了')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '将基准稿恢复到当前剧本' }));
    expect(last.sequence).toEqual(initial.sequence);
    expect(last.production!.brief).toBe('产品保留商标');
    expect(last.production!.script.episodes[1].shots[0].dialogue).toBe('终于到了。');
    await user.click(screen.getByRole('button', { name: '分镜' }));
    await user.selectOptions(
      screen.getByLabelText('当前分集'),
      last.production!.script.episodes[1].id,
    );
    await user.click(screen.getByRole('button', { name: '预览所选 1 镜计划' }));
    const episode = last.production!.script.episodes[1];
    expect(plan).toHaveBeenCalledWith(expect.stringContaining('终于到了。'), false, undefined, [
      expect.objectContaining({
        duration: 5,
        lineAtGeneration: boardLine(episode.id, episode.shots[0]),
      }),
    ]);
  });
});
