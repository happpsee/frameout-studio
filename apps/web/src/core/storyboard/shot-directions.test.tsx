import { boardLine, frameLine } from './input-versions';
import { outdatedCards } from './outdated';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initialState, restoreProject, serializeProject } from '../project/project';
import { defaults } from '../../shell/settings/preferences';
import { blankBook, blankShot, cleanScript } from '../production/book';
import { shotPrompt } from '../production/breakdown';
import { compareScripts, restoreScriptField } from '../production/review';
import { createWorkflow } from '../generation/workflow';
import CardPrompt from '../generation/CardPrompt';
import { cardPrompt } from '../generation/card-prompt';
import { optimizeMessages } from '../generation/prompt-optimizer';
import { breakDownScript } from './breakdown-ai';
import { cleanStoryboard, placeShots } from './shot-cards';
import { writeVideoPrompts } from './shot-videos';
import { shotDescription, shotText } from './shot-directions';
import ShotEditor from './ShotEditor';

const askDirector = vi.hoisted(() => vi.fn());
vi.mock('../director/director-brain', async importOriginal => ({
  ...(await importOriginal<typeof import('../director/director-brain')>()),
  askDirector,
}));
const shot = {
  framing: '中景',
  angle: '俯拍',
  motion: '推进',
  lighting: '侧光',
  grading: '低饱和',
  transition: '叠化',
  music: '静谧',
  effects: '雨声',
  dialogue: '林舟：明天见。',
  emotion: '不舍',
  tone: '轻声',
  seconds: 5,
};
const config = defaults('ark');
const director = { config, model: 'fixture', world: undefined, library: null };
const note = { id: 'script', kind: 'text' as const, x: 0, y: 0, title: '剧本', text: '雨中的车站' };
beforeEach(() => {
  askDirector.mockReset();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});
afterEach(cleanup);

it('takes directions from the AI breakdown and preserves them across a project round trip', async () => {
  askDirector.mockResolvedValue(JSON.stringify({ shots: [{ prompt: '车站', ...shot }] }));
  const breakdown = await breakDownScript({ ...director, script: '车站', density: 'normal' });
  const schema = askDirector.mock.calls[0][0].prompt;
  for (const key of Object.keys(shot)) expect(schema).toContain('"' + key + '"');
  const project = initialState();
  placeShots(project, note, breakdown.shots);
  const loaded = restoreProject(JSON.parse(JSON.stringify(serializeProject(project))));
  expect(loaded.cards[0].storyboard).toMatchObject(shot);
  const legacy = cleanStoryboard({
    framing: '特写',
    seconds: 3,
    motion: '',
    dialogue: '',
    tone: null,
    music: 42,
  });
  expect(shotText('画面', legacy, 'video')).toBe('画面；景别：特写');
});

it('keeps motion and sound out of the still and omits blank fields and orphaned delivery notes', () => {
  const text = shotText('车站。', shot, 'image');
  expect(text).toBe('车站。 景别：中景；机位：俯拍；光线：侧光；调色：低饱和');
  expect(shotDescription(text, shot)).toBe('车站。');
  expect(shotDescription('手写描述', shot)).toBe('手写描述');
  const video = shotText('车站', { ...shot, angle: ' ', dialogue: '' }, 'video');
  expect(video).toContain('转场：叠化；配乐情绪：静谧；音效：雨声');
  expect(video).not.toMatch(/机位|台词|情绪：不舍|语气/);
  expect(shotText('手写描述', { ...shot, manual: true }, 'video')).toBe('手写描述');
  expect(shotText('手写描述', undefined, 'image')).toBe('手写描述');
});

it('passes the shot to the director for rewriting and video, without rewriting manual shots', async () => {
  const project = initialState();
  const auto = { prompt: '车站', ...shot, who: [] };
  placeShots(project, note, [auto, auto, auto]);
  const shots = project.cards;
  shots[0].storyboard!.manual = true;
  shots[0].prompt = '只按原文走';
  const manual = await writeVideoPrompts({ ...director, shots: [shots[0]] });
  expect(manual).toEqual(['只按原文走']);
  expect(askDirector).not.toHaveBeenCalled();
  askDirector.mockResolvedValue(JSON.stringify({ videos: [{ n: 1, prompt: '导演稿' }] }));
  const results = await writeVideoPrompts({ ...director, shots });
  expect(results.slice(0, 2)).toEqual(['只按原文走', '导演稿']);
  expect(results[2]).toContain('语气：轻声');
  const asked = askDirector.mock.calls[0][0].prompt;
  expect(asked).not.toContain('只按原文走');
  const rewrite = optimizeMessages({ idea: '车站', target: 'video', references: [], shot });
  for (const value of [
    '机位：俯拍',
    '调色：低饱和',
    '配乐情绪：静谧',
    '音效：雨声',
    '台词情绪：不舍',
    '语气：轻声',
  ]) {
    expect(asked).toContain(value);
    expect(rewrite.prompt).toContain(value);
  }
});

it('previews edits locally, cancels changes, and saves blank fields and custom options', () => {
  const onSave = vi.fn();
  render(
    <ShotEditor name="镜头 1" description="车站" shot={shot} disabled={false} onSave={onSave} />,
  );
  const click = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name: new RegExp(name) }));
  click('镜头设置');
  fireEvent.change(screen.getByLabelText('机位'), { target: { value: '仰拍' } });
  click('取消');
  expect(onSave).not.toHaveBeenCalled();
  click('镜头设置');
  expect(screen.getByLabelText<HTMLInputElement>('机位').value).toBe('俯拍');
  fireEvent.change(screen.getByLabelText('机位'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('光线'), { target: { value: '月光下的轮廓光' } });
  click('视频提示词');
  expect(screen.getByText(/台词情绪：不舍；语气：轻声/).textContent).not.toContain('机位：');
  click('保存镜头');
  expect(onSave).toHaveBeenCalledWith({ ...shot, angle: '', lighting: '月光下的轮廓光' }, '车站');
  expect(askDirector).not.toHaveBeenCalled();
});

it('updates an open prompt on shot undo and redo without losing drafts on unrelated edits', () => {
  const project = initialState();
  placeShots(project, note, [{ prompt: '空站台', ...shot, who: [] }]);
  const original = project.cards[0];
  const edited = { ...original, prompt: '列车进站', storyboard: { ...shot, framing: '远景' } };
  const onRun = vi.fn();
  const onSaveShot = vi.fn();
  const panel = (card: typeof original) => (
    <CardPrompt
      key={card.id}
      card={card}
      plan={cardPrompt(card, [card])!}
      config={config}
      directorModel="fixture"
      texts={[]}
      references={{ cards: [], global: 0, editable: true }}
      busy={false}
      onRun={onRun}
      onSaveShot={onSaveShot}
      onClose={vi.fn()}
      onReorder={vi.fn()}
      onUnlink={vi.fn()}
      toast={vi.fn()}
    />
  );
  const { rerender } = render(panel(original));
  const field = () => screen.getByLabelText<HTMLTextAreaElement>('这张素材的提示词');
  const generate = () => fireEvent.click(screen.getByRole('button', { name: /生成图片/ }));

  fireEvent.change(field(), { target: { value: '列车进站' } });
  fireEvent.click(screen.getByRole('button', { name: /镜头设置/ }));
  fireEvent.change(screen.getByLabelText('景别'), { target: { value: '远景' } });
  fireEvent.click(screen.getByRole('button', { name: '保存镜头' }));
  expect(onSaveShot).toHaveBeenCalledWith(edited.storyboard, '列车进站');
  rerender(panel(edited));
  expect(field().value).toBe('列车进站');

  rerender(panel(original));
  expect(field().value).toBe('空站台');
  expect(onRun).not.toHaveBeenCalled();
  generate();
  expect(onRun.mock.calls[0][1]).toBe(shotText('空站台', shot, 'image'));

  rerender(panel(edited));
  expect(field().value).toBe('列车进站');
  generate();
  expect(onRun.mock.calls[1][1]).toBe(shotText('列车进站', edited.storyboard, 'image'));

  fireEvent.change(field(), { target: { value: '准备发车' } });
  rerender(panel({ ...edited, x: edited.x + 100 }));
  rerender(panel(edited));
  expect(field().value).toBe('准备发车');
  expect(onRun).toHaveBeenCalledTimes(2);
});

it('maintains separate image and video prompts and restores a single field of a script version', () => {
  const book = blankBook();
  const original = {
    ...blankShot(),
    ...shot,
    action: '站台',
    speaker: '林舟',
    dialogue: '明天见。',
  };
  book.script.episodes = [{ id: 'ep', title: '第一集', shots: [original] }];
  const current = cleanScript(book.script);
  const edited = current.episodes[0].shots[0];
  edited.angle = '仰拍';
  edited.music = '伤感';
  const changes = compareScripts(book.script, current);
  expect(changes.map(item => item.field)).toEqual([
    '第一集 · 镜头 1 · 机位',
    '第一集 · 镜头 1 · 配乐情绪',
  ]);
  restoreScriptField(current, book.script, changes[0].location!);
  expect(edited.angle).toBe(shot.angle);
  expect(edited.music).toBe('伤感');
  const image = shotPrompt(edited, book, undefined, 'image');
  const videoPrompt = shotPrompt(edited, book, undefined, 'video');
  const lineAtGeneration = boardLine('ep', edited);
  const workflow = createWorkflow(image, true, config, [
    { duration: 5, videoPrompt, lineAtGeneration },
  ]);
  expect(workflow.steps.map(step => step.lineAtGeneration)).toEqual([
    lineAtGeneration,
    lineAtGeneration,
  ]);
  expect(workflow.steps[0].prompt).not.toMatch(/配乐|音效|语气|明天见/);
  expect(workflow.steps[1].prompt).toContain('配乐情绪：伤感');
  expect(workflow.steps[1].prompt).toContain('林舟说：「明天见。」');
});

it('marks a shot and its video stale after saving revised dialogue in the settings', () => {
  const project = initialState();
  placeShots(project, note, [{ prompt: '站台', ...shot, who: [] }]);
  const frame = project.cards[0];
  delete frame.label;
  frame.lineAtGeneration = frameLine(frame);
  project.cards.push({
    kind: 'video',
    id: 'clip',
    src: 'file',
    name: 'clip',
    x: 0,
    y: 0,
    sourceId: frame.id,
    lineAtGeneration: frameLine(frame),
  });
  expect(outdatedCards(project, null).size).toBe(0);
  frame.storyboard = cleanStoryboard({ ...shot, dialogue: '林舟：后会有期。' });
  const stale = outdatedCards(project, null);
  expect(stale.get(frame.id)).toBe('line');
  expect(stale.get('clip')).toBe('line');
});
