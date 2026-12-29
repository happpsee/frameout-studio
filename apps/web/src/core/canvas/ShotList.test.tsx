import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Card, ProjectState } from '../../types';
import { CanvasCard } from './CanvasCard';
import ShotList from './ShotList';

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  x: 0,
  y: 0,
  name: id,
  kind: 'image',
  src: `/${id}.png`,
  ...extra,
});
const project = (value: Partial<ProjectState>): ProjectState => ({
  version: 1,
  title: 't',
  camera: { x: 0, y: 0, zoom: 1 },
  selected: null,
  sequence: [],
  cards: [],
  ...value,
});
afterEach(cleanup);

describe('ShotList', () => {
  it('lists each script with its shots and adds the newest video of a row to the cut', () => {
    const onAddShot = vi.fn();
    const onLocate = vi.fn();
    render(
      <ShotList
        update={vi.fn()}
        project={project({
          notes: [{ id: 'n1', x: 0, y: 0, kind: 'script', title: '第一集', text: '一\n二' }],
          cards: [
            card('frame', { noteId: 'n1', prompt: '清晨的森林' }),
            card('take', { kind: 'video', sourceId: 'frame', noteId: 'n1' }),
            card('upload'),
          ],
        })}
        onPreview={vi.fn()}
        onAddShot={onAddShot}
        onLocate={onLocate}
      />,
    );
    const episode = screen.getByRole('region', { name: '第一集' });
    expect(within(episode).getByText('脚本 2 个镜头 · 已有 1 个')).toBeTruthy();
    expect(within(episode).getByText('清晨的森林')).toBeTruthy();
    fireEvent.click(within(episode).getByRole('button', { name: '视频加入成片' }));
    expect(onAddShot).toHaveBeenCalledWith('take');
    fireEvent.click(within(episode).getByRole('button', { name: '在画布中编辑脚本' }));
    expect(onLocate).toHaveBeenCalledWith({ noteId: 'n1' });
    const rest = screen.getByRole('region', { name: '其他素材' });
    fireEvent.click(within(rest).getByRole('button', { name: '加入成片' }));
    expect(onAddShot).toHaveBeenLastCalledWith('upload');
  });
});

it('shows which results are outdated on the canvas and in the list without requesting a remake', () => {
  const update = vi.fn();
  const picture = card('frame');
  const take = card('take', { kind: 'video', sourceId: 'frame' });
  const { unmount } = render(
    <CanvasCard
      card={picture}
      outdated="cast"
      selected={false}
      dragging={false}
      reference={false}
      onSelect={vi.fn()}
      onOpen={vi.fn()}
      onDuration={vi.fn()}
    />,
  );
  expect(screen.getByText('已过期').title).toBe('角色设定图或描述已更改');
  unmount();
  render(
    <ShotList
      update={update}
      project={project({ cards: [picture, take, card('other')] })}
      outdated={
        new Map([
          ['frame', 'cast'],
          ['take', 'frame'],
        ])
      }
      onPreview={vi.fn()}
      onAddShot={vi.fn()}
      onLocate={vi.fn()}
    />,
  );
  expect(screen.getByRole('status').textContent).toContain('2 个已过期');
  expect(screen.getAllByText('已过期')).toHaveLength(2);
  expect(screen.getByTitle('引用的分镜图已过期')).toBeTruthy();
  expect(update).not.toHaveBeenCalled();
});
