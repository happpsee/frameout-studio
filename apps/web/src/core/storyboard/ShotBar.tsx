// The bar over the canvas while shot cards wait: how many, how long, and one button that
// generates them all in order (the shot plan), with what that would cost. While it runs, how far
// it has got and a way to stop it.
import { msg } from '../../i18n';
import type { AIConfig, Card, ProjectState } from '../../types';
import { referenceCards, supportsReferences } from '../generation/consistency';
import { formatYuan, quote } from '../generation/pricing';
import type { useWorkflow } from '../generation/useWorkflow';
import { PLANNED_SHOTS } from '../generation/workflow';
import { castInText, pictureRoom, planPictures } from '../world/cast';
import { useWorldLibrary } from '../world/useWorldLibrary';
import { waitingShots } from './shot-cards';

/** What generating these shots would cost, each with the sheet pictures its names bring in. */
function price(
  shots: Card[],
  project: ProjectState,
  config: AIConfig,
  library: ReturnType<typeof useWorldLibrary>,
) {
  const base = supportsReferences(config.provider) ? referenceCards(project).length : 0;
  const room = pictureRoom({ provider: config.provider, video: false, base });
  let total = 0;
  for (const shot of shots) {
    const hits = library ? castInText(shot.prompt ?? '', project.world, library) : [];
    const each = quote(config, 'image', base + planPictures(hits, room).picked.length);
    if (each === null) return null;
    total += each;
  }
  return total;
}

export default function ShotBar(props: {
  project: ProjectState;
  config: AIConfig;
  workflow: ReturnType<typeof useWorkflow>;
  busy: boolean;
  onClear: (ids: string[]) => void;
  toast: (message: string) => void;
}) {
  const { project, workflow } = props;
  const library = useWorldLibrary();
  const plan = project.workflow;
  const filling = plan?.steps.filter(step => step.replace) ?? [];
  if (workflow.running && filling.length) {
    const done = filling.filter(step => step.status === 'succeeded').length;
    return (
      <div className="fo-shot-bar" role="status">
        <span>
          <strong>{msg('正在生成分镜图', 'Generating storyboard')}</strong> {done}/{filling.length}
        </span>
        <button type="button" onClick={workflow.pause}>
          {msg('暂停', 'Pause')}
        </button>
      </div>
    );
  }
  const waiting = waitingShots(project.cards);
  if (!waiting.length) return null;
  const batch = waiting.slice(0, PLANNED_SHOTS);
  const seconds = waiting.reduce((sum, card) => sum + (card.storyboard?.seconds ?? 0), 0);
  const cost = price(batch, project, props.config, library);
  function generate() {
    try {
      workflow.plan(
        batch.map(card => card.prompt!.replace(/\s+/g, ' ').trim()).join('\n'),
        false,
        undefined,
        batch.map(card => ({ duration: card.storyboard!.seconds, replace: card.id })),
      );
      void workflow.start();
    } catch (error) {
      props.toast(error instanceof Error ? error.message : msg('没能开始', 'Could not start'));
    }
  }
  return (
    <div className="fo-shot-bar" role="status">
      <span>
        <strong>
          {msg(`${waiting.length} 个镜头待生成`, `${waiting.length} shots to generate`)}
        </strong>
        <span className="fo-shot-bar-faint">
          {msg(
            ` · 共 ${seconds} 秒 · 点镜头卡可以改描述`,
            ` · ${seconds}s · click a shot to edit it`,
          )}
        </span>
      </span>
      <button type="button" onClick={() => props.onClear(waiting.map(card => card.id))}>
        {msg('撤销拆分', 'Remove these shots')}
      </button>
      <button type="button" className="fo-shot-bar-go" disabled={props.busy} onClick={generate}>
        {msg(`生成 ${batch.length} 张分镜图`, `Generate ${batch.length} frames`)}
        {cost !== null && ` ≈${formatYuan(cost)}`}
      </button>
    </div>
  );
}
