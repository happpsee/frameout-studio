import { useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { ProjectState, UpdateProject } from '../../types';
import { sourced } from '../../shell/settings/account';
import { freeSpot, STEP_X } from '../canvas/canvas-layout';
import { formatYuan } from '../generation/pricing';
import type { useGeneration } from '../generation/useGeneration';
import { useWorldLibrary } from '../world/useWorldLibrary';
import { pendingGrid } from './pending-grid';
import { waitingShots } from './shot-cards';
import { fillGrid, minSide, planGrid } from './shot-grid';
import './shot-grid.css';

interface Props {
  ids: string[];
  project: ProjectState;
  getProject: () => ProjectState;
  update: UpdateProject;
  generation: ReturnType<typeof useGeneration>;
  busy: boolean;
  toast: (message: string) => void;
}

export default function ShotGrid({
  ids,
  project,
  getProject,
  update,
  generation,
  busy,
  toast,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [choice, setChoice] = useState(2);
  const [running, setRunning] = useState(false);
  const submitting = useRef(false);
  const library = useWorldLibrary();
  const shots = waitingShots(project.cards).filter(card => ids.includes(card.id));
  if (shots.length < 2 || shots.length !== ids.length) return null;
  const minimum = minSide(shots.length);
  const side = Math.max(minimum, choice);
  const config = sourced(generation.config, 'image');
  let plan: ReturnType<typeof planGrid> | undefined;
  let error = '';
  try {
    plan = planGrid(shots, side, project, config, library);
  } catch (cause) {
    error = cause instanceof Error ? cause.message : msg('无法生成宫格', 'Cannot build grid');
  }
  const submit = async () => {
    if (!plan || busy || submitting.current) return;
    submitting.current = true;
    setRunning(true);
    dialog.current?.close();
    let masterId = '';
    try {
      const position = freeSpot(project.cards, {
        x: Math.max(...shots.map(card => card.x)) + STEP_X,
        y: shots[0].y,
      });
      await generation.generate(undefined, {
        mode: 'image',
        prompt: plan.prompt,
        references: plan.references,
        grid: pendingGrid(shots, side, project),
        position,
        onCard: id => {
          masterId = id;
        },
      });
      // Desktop settlement owns both the original and its tiles, including after a restart.
      if (generation.engineOn) return;
      const master = getProject().cards.find(card => card.id === masterId);
      if (!master || master.job || master.kind !== 'image') return;
      await fillGrid(master, shots, side, update);
      toast(
        msg(
          '分镜已放回原位，宫格原图保留在画布上。',
          'Frames filled. The full grid is also on the canvas.',
        ),
      );
    } catch {
      toast(
        msg(
          '未能切分宫格。请先检查画布上的原图和供应商账单，避免重复生成。',
          'Could not split the grid. Check the canvas and your bill before submitting again.',
        ),
      );
    } finally {
      submitting.current = false;
      setRunning(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="fo-small-button"
        disabled={busy || running}
        onClick={() => {
          setChoice(minimum);
          dialog.current?.showModal();
        }}
      >
        {msg('按宫格一起出', 'Generate as grid')}
      </button>
      <dialog ref={dialog} className="fo-shot-grid" aria-label={msg('宫格分镜', 'Storyboard grid')}>
        <header>
          <h2>{msg('宫格分镜', 'Storyboard grid')}</h2>
          <label>
            {msg('布局', 'Layout')}
            <select value={side} onChange={event => setChoice(Number(event.target.value))}>
              {[2, 3, 4, 5, 6, 7, 8].map(n => (
                <option key={n} value={n} disabled={n < minimum}>
                  {n} × {n}
                </option>
              ))}
            </select>
          </label>
        </header>
        <div
          className="fo-shot-cells"
          style={{ gridTemplateColumns: `repeat(${side},minmax(0,1fr))` }}
        >
          {Array.from({ length: Math.min(64, side * side) }, (_, i) => {
            const card = shots[i];
            return (
              <div key={i} title={card?.prompt}>
                {card ? (
                  <>
                    <strong>{card.name}</strong>
                    {side <= 4 && <small>{card.prompt}</small>}
                  </>
                ) : (
                  msg('留白', 'Blank')
                )}
              </div>
            );
          })}
        </div>
        <p>
          {msg(
            '只生成一张大图，按从左到右、从上到下的顺序切分并填回卡片。单格分辨率较低，原图保留在画布上。',
            'Generate one image and split it into the selected cards in reading order. Each frame has a lower resolution. The original stays on the canvas.',
          )}
        </p>
        {error && <p role="alert">{error}</p>}
        <footer>
          <span>
            {config.imageModel} · {config.imageSize}
          </span>
          <strong>
            {plan &&
              (plan.price === null
                ? msg('按服务商账单计费', 'Provider pricing')
                : msg('预计 ', 'Estimate ') + formatYuan(plan.price))}
          </strong>
          <button type="button" onClick={() => dialog.current?.close()}>
            {msg('取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="fo-primary-button"
            disabled={busy || running || !plan}
            onClick={() => void submit()}
          >
            {msg('生成 1 张并切分', 'Generate and split')}
          </button>
        </footer>
      </dialog>
    </>
  );
}
