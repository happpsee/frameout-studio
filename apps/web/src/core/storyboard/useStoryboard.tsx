// AI 拆分镜 in the studio: a note's script goes to the chat model, the user confirms who is who,
// and the shots land beside the note as empty cards that the bar above the canvas fills.
import { useRef, useState, type RefObject } from 'react';
import { msg } from '../../i18n';
import type { AIConfig, ProjectState, UpdateProject } from '../../types';
import { displayProviderError } from '../generation/provider-error-text';
import type { useWorkflow } from '../generation/useWorkflow';
import { librarySnapshot, loadLibrary } from '../world/world-library';
import { directorModel } from '../director/director-brain';
import { breakDownScript, type Breakdown, type Density } from './breakdown-ai';
import BreakdownConfirm from './BreakdownConfirm';
import ShotBar from './ShotBar';
import { joinCast, keepPeople, placeShots, type Decision } from './shot-cards';
import './storyboard.css';

export function useStoryboard(o: {
  project: ProjectState;
  projectRef: RefObject<ProjectState>;
  update: UpdateProject;
  config: AIConfig;
  workflow: ReturnType<typeof useWorkflow>;
  busy: boolean;
  toast: (message: string) => void;
  needSettings: (message: string) => void;
  addToSequence: (ids: string[]) => void;
  importFiles: (files: File[], point?: { x: number; y: number }) => Promise<string[]>;
}) {
  const [reading, setReading] = useState<string | null>(null);
  const [result, setResult] = useState<{ noteId: string; breakdown: Breakdown } | null>(null);
  const [saving, setSaving] = useState(false);
  const job = useRef<AbortController | null>(null);

  async function run(noteId: string, density: Density) {
    const project = o.projectRef.current;
    const note = project.notes?.find(item => item.id === noteId);
    if (!note?.text.trim() || job.current) return;
    if (!o.config.key) {
      o.needSettings(
        msg('先连接一个生成服务，拆分镜要用它的对话模型。', 'Connect a provider first.'),
      );
      return;
    }
    const controller = new AbortController();
    job.current = controller;
    setReading(noteId);
    try {
      const library = await loadLibrary().catch(() => null);
      const breakdown = await breakDownScript({
        script: note.text,
        density,
        config: o.config,
        model: directorModel(o.config, project),
        world: project.world,
        library,
        signal: controller.signal,
      });
      setResult({ noteId, breakdown });
    } catch (error) {
      if (!controller.signal.aborted)
        o.toast(
          displayProviderError(
            error instanceof Error ? error.message : msg('拆分镜失败', 'Breakdown failed'),
          ),
        );
    } finally {
      job.current = null;
      setReading(null);
    }
  }

  async function confirm(decisions: Decision[]) {
    if (!result) return;
    const project = o.projectRef.current;
    const note = project.notes?.find(item => item.id === result.noteId);
    if (!note) return setResult(null);
    setSaving(true);
    try {
      const worldId = project.world?.id;
      const known = worldId && librarySnapshot()?.worlds.some(item => item.id === worldId);
      const entries = known ? await keepPeople(worldId, result.breakdown.people, decisions) : [];
      o.update(draft => {
        if (worldId && entries.length) joinCast(draft, worldId, entries);
        placeShots(draft, note, result.breakdown.shots);
      });
      o.toast(
        msg(
          `排好了 ${result.breakdown.shots.length} 个镜头，在脚本右边`,
          `${result.breakdown.shots.length} shots placed beside the script`,
        ),
      );
      setResult(null);
    } catch (error) {
      o.toast(error instanceof Error ? error.message : msg('没能保存', 'Could not save'));
    } finally {
      setSaving(false);
    }
  }

  return {
    /** The note whose script is being read, if any. */
    reading,
    run: (noteId: string, density: Density) => void run(noteId, density),
    bar: (
      <ShotBar
        project={o.project}
        projectRef={o.projectRef}
        importFiles={o.importFiles}
        update={o.update}
        model={directorModel(o.config, o.project)}
        addToSequence={o.addToSequence}
        config={o.config}
        workflow={o.workflow}
        busy={o.busy}
        toast={o.toast}
        onClear={ids =>
          o.update(draft => {
            draft.cards = draft.cards.filter(card => !ids.includes(card.id));
          })
        }
      />
    ),
    dialog: result && (
      <BreakdownConfirm
        breakdown={result.breakdown}
        worldId={o.project.world?.id}
        saving={saving}
        onConfirm={decisions => void confirm(decisions)}
        onCancel={() => setResult(null)}
      />
    ),
  };
}
