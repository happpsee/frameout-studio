import { isProviderId } from '@frameout/shared';
import { msg } from '../../i18n';
import type { ProjectState, Workflow, WorkflowStep } from '../../types';
import { castInText, pictureRoom, planPictures, type PicturePlan } from '../world/cast';
import { librarySnapshot } from '../world/world-library';

/** The same automatic picture selection as prepareCast, without loading media in the render path. */
export function batchPictures(
  step: WorkflowStep,
  world: ProjectState['world'],
  config: Workflow['config'],
  base: number,
): string[] | null {
  if (step.mode !== 'image' || !world) return [];
  const { provider, imageModel } = config;
  if (!isProviderId(provider)) return [];
  const room = pictureRoom({ provider, imageModel, video: false, base });
  if (!room) return [];
  const library = librarySnapshot();
  if (!library) return null;
  const hits = castInText(step.prompt.trim(), world, library);
  return planPictures(hits, room).picked.map(item => item.mediaId);
}

/** The budget applies to the pictures shown at confirmation, even if a later read fails. */
export class BatchPicturesChanged extends Error {
  constructor() {
    super(
      msg(
        '步骤未报价，或角色参考图已变更或无法读取，尚未提交此步骤。请核对素材和报价后继续。',
        'Missing quote or changed or unavailable cast pictures. Check the pictures and estimate before resuming this step.',
      ),
    );
  }
}

export function checkBatchPictures(expected: string[] | undefined, plan: PicturePlan) {
  if (
    expected &&
    (expected.length !== plan.picked.length ||
      expected.some((id, index) => plan.picked[index].mediaId !== id))
  )
    throw new BatchPicturesChanged();
}
