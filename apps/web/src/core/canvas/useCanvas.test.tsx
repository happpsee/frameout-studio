// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { initialState } from '../project/project';
import { useCanvas } from './useCanvas';
import { useStudioShortcuts } from './useStudioShortcuts';
import FlowStage from './FlowStage';
import type { ProjectState, UpdateProject } from '../../types';

const commits: ProjectState[] = [];
let latestCanvas: () => ReturnType<typeof useCanvas>;
const onFiles = vi.fn();
const addToSequence = vi.fn();
const oneCard: ProjectState['cards'] = [
  { id: 'one', x: 10, y: 20, name: 'one', src: '/assets/a.png', kind: 'image' },
];
beforeEach(() => {
  commits.length = 0;
  onFiles.mockReset();
  addToSequence.mockReset();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function Harness({
  cards = oneCard,
  active = true,
  children,
}: {
  cards?: ProjectState['cards'];
  active?: boolean;
  children?: (canvas: ReturnType<typeof useCanvas>) => ReactNode;
}) {
  const [project, setProject] = useState<ProjectState>({
    version: 1,
    title: 'test',
    camera: { x: 70, y: 20, zoom: 0.8 },
    selected: null,
    sequence: [],
    cards,
  });
  const projectRef = useRef(project);
  const viewportRef = useRef<HTMLElement>(null);
  const update: UpdateProject = useCallback((recipe, record = true) => {
    const next = JSON.parse(JSON.stringify(projectRef.current));
    recipe(next);
    projectRef.current = next;
    setProject(next);
    if (record) commits.push(next);
  }, []);
  const canvas = useCanvas({
    active,
    viewportRef,
    projectRef,
    update,
    addToSequence,
    onFiles,
    onBackgroundDoubleClick: vi.fn(),
  });
  latestCanvas = () => canvas;
  return (
    <>
      <main ref={viewportRef} data-testid="viewport" hidden={!active}>
        {children?.(canvas)}
        {project.cards.map(card => (
          <article key={card.id} className="fo-card" data-id={card.id}>
            <button className="fo-media" data-testid={card.id === 'one' ? 'card' : card.id}>
              {card.id}
            </button>
          </article>
        ))}
      </main>
      <output data-testid="group">{canvas.selection.ids.join(',')}</output>
      <output data-testid="selected">{project.selected ?? ''}</output>
    </>
  );
}
const threeCards: ProjectState['cards'] = [
  { id: 'one', x: 10, y: 20, name: 'one', src: '/a.png', kind: 'image' },
  { id: 'two', x: 400, y: 20, name: 'two', src: '/b.png', kind: 'image' },
  { id: 'three', x: 10, y: 400, name: 'three', src: '/c.png', kind: 'image' },
];
it('fitting an empty canvas returns to the same clear view as a new project', () => {
  const { getByTestId } = render(<Harness cards={[]} />);
  Object.defineProperty(getByTestId('viewport'), 'clientWidth', { value: 1280 });
  act(() => latestCanvas().fit(false));
  expect(latestCanvas().camera).toEqual(initialState().camera);
});

describe('drag', () => {
  it('saves every moved card in one history entry when the drag ends', () => {
    render(<Harness cards={threeCards} />);
    act(() =>
      latestCanvas().flow.finishDrag(
        [
          { id: 'one', x: 60, y: 45 },
          { id: 'two', x: 450, y: 45 },
        ],
        0,
      ),
    );
    expect(commits).toHaveLength(1);
    expect(commits[0].cards.map(c => [c.x, c.y])).toEqual([
      [60, 45],
      [450, 45],
      [10, 400],
    ]);
    expect(addToSequence).not.toHaveBeenCalled();
  });
});
function paste(target: Element, files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: { files } });
  fireEvent(target, event);
  return event;
}
describe('paste', () => {
  const image = new File(['x'], 'image.png', { type: 'image/png' });
  it('imports a pasted image at the viewport centre', () => {
    render(<Harness />);
    const event = paste(document.body, [image]);
    expect(event.defaultPrevented).toBe(true);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0]).toHaveLength(1);
    expect([...onFiles.mock.calls[0][0]]).toEqual([image]);
  });
});

it('keeps shortcuts off the selected card while a dialog is open, even before focus moves', () => {
  const project = { ...initialState(), cards: oneCard, selected: 'one' };
  const removeSelected = vi.fn();
  const undo = vi.fn();
  renderHook(() =>
    useStudioShortcuts({
      isActive: true,
      active: false,
      projectRef: { current: project },
      removeSelected,
      undo,
      redo: vi.fn(),
      cancelGesture: vi.fn(),
      fitCanvas: vi.fn(),
      zoomBy: vi.fn(),
      setTool: vi.fn(),
      update: vi.fn(),
      tidyCanvas: vi.fn(),
      setZoomOpen: vi.fn(),
    }),
  );
  const { getByText, rerender } = render(
    <>
      <button>存入世界观</button>
      <div role="dialog">
        <button>关闭</button>
      </div>
    </>,
  );
  const backspace = { key: 'Backspace', code: 'Backspace' };
  const undoKey = { key: 'z', code: 'KeyZ', ctrlKey: true };
  fireEvent.keyDown(getByText('存入世界观'), backspace);
  fireEvent.keyDown(getByText('关闭'), undoKey);
  rerender(<dialog open />);
  fireEvent.keyDown(document.body, backspace);
  expect(removeSelected).not.toHaveBeenCalled();
  expect(undo).not.toHaveBeenCalled();

  rerender(
    <>
      <dialog />
      <div hidden>
        <div role="dialog" />
      </div>
    </>,
  );
  fireEvent.keyDown(document.body, backspace);
  fireEvent.keyDown(document.body, undoKey);
  expect(removeSelected).toHaveBeenCalledTimes(1);
  expect(undo).toHaveBeenCalledTimes(1);
});

it('leaves paste, Space and Escape to a custom dialog without cancelling multi-selection', () => {
  render(<Harness cards={threeCards} />);
  act(() => latestCanvas().selection.add(['one', 'two']));
  const dialog = render(<div role="dialog" />);
  const image = new File(['x'], 'image.png', { type: 'image/png' });
  paste(document.body, [image]);
  fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
  fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' });
  expect(onFiles).not.toHaveBeenCalled();
  expect(latestCanvas().space).toBe(false);
  expect(latestCanvas().selection.ids).toEqual(['one', 'two']);
  dialog.unmount();
  fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' });
  expect(latestCanvas().selection.ids).toEqual([]);
});

it('keeps a selected reference line in a native dialog and while the project list is active', async () => {
  const cards = [threeCards[0], { ...threeCards[1], referenceIds: ['one'] }];
  const onUnlink = vi.fn();
  const studio = (active: boolean) => (
    <Harness cards={cards} active={active}>
      {canvas => (
        <FlowStage
          canvas={canvas}
          cards={cards}
          notes={[]}
          sequence={[]}
          film={undefined}
          selected={null}
          consistency={undefined}
          render={{ card: () => null, note: () => null, film: () => null }}
          raised={new Set()}
          onLink={vi.fn()}
          onDraft={vi.fn()}
          onRename={vi.fn()}
          onUnlink={onUnlink}
        />
      )}
    </Harness>
  );
  const { container, rerender } = render(studio(true));
  fireEvent.click(container.querySelector('.react-flow__edge.is-reference')!);
  expect(container.querySelector('.fo-link-label.is-selected')).toBeTruthy();
  const pressDelete = async (target: Element, code = 'Delete') => {
    const key = { key: code, code };
    await act(async () => {
      fireEvent.keyDown(target, key);
    });
    fireEvent.keyUp(target, key);
  };
  const guide = render(<dialog open>使用指南</dialog>);
  await pressDelete(guide.getByRole('dialog'));
  expect(onUnlink).not.toHaveBeenCalled();
  guide.unmount();
  rerender(studio(false));
  await pressDelete(document.body);
  await pressDelete(document.body, 'Backspace');
  expect(onUnlink).not.toHaveBeenCalled();
  rerender(studio(true));
  await pressDelete(document.body);
  expect(onUnlink).toHaveBeenCalledWith('one>two:reference');
});
