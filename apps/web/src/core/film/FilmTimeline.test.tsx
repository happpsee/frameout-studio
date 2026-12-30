import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { produce } from 'immer';
import { afterEach, expect, it, vi } from 'vitest';
import { defaults } from '../../shell/settings/preferences';
import type { ProjectState } from '../../types';
import { initialState } from '../project/project';
import FilmTimeline from './FilmTimeline';

vi.mock('../director/director-brain', async importOriginal => ({
  ...(await importOriginal<object>()),
  askDirector: vi.fn(async () =>
    JSON.stringify({ operations: [{ op: 'remove_shots', shotIds: ['first'] }] }),
  ),
}));
afterEach(cleanup);

it.each([
  ['Delete', '取消', 1],
  ['Backspace', '照这样改', 1],
  ['s', '照这样改', 3],
] as const)(
  'does not apply %s while the editing assistant awaits confirmation',
  async (key, button, count) => {
    const project = initialState();
    project.cards = [
      { id: 'city', x: 0, y: 0, name: '城市', src: '/assets/still-city.webp', kind: 'image' },
    ];
    project.sequence = [
      { id: 'first', cardId: 'city', duration: 4 },
      { id: 'second', cardId: 'city', duration: 4 },
    ];
    const commits: ProjectState[] = [];
    const { container } = render(
      <FilmTimeline
        project={project}
        update={recipe => {
          commits.push(produce(project, recipe));
        }}
        config={defaults('ark')}
        toast={vi.fn()}
        onPreview={vi.fn()}
        onPlay={vi.fn()}
        onToCanvas={vi.fn()}
      />,
    );
    // Put the playhead inside the shot so either split or delete would succeed.
    fireEvent(
      container.querySelector('.fo-timeline-content')!,
      new MouseEvent('pointerdown', { bubbles: true, clientX: 62 }),
    );
    const shot = screen.getByRole('button', { name: '镜头 1：城市' });
    fireEvent.click(shot);
    fireEvent.change(screen.getByLabelText('剪辑助手'), { target: { value: '去掉第一镜' } });
    fireEvent.click(screen.getByRole('button', { name: '改' }));
    const dialog = within(await screen.findByRole('dialog', { name: '确认改动' }));
    fireEvent.keyDown(dialog.getByRole('button', { name: button }), { key });
    expect(commits).toHaveLength(0);
    fireEvent.click(dialog.getByRole('button', { name: '取消' }));
    fireEvent.keyDown(shot, { key });
    expect(commits).toHaveLength(1);
    expect(commits[0].sequence).toHaveLength(count);
  },
);
