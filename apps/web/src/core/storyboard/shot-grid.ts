import { msg } from '../../i18n';
import type { AIConfig, Card, ProjectState, UpdateProject } from '../../types';
import { DRAFT_LABEL, sentReferences } from '../canvas/card-links';
import { linkedTexts, withTexts } from '../canvas/text-links';
import { cutSheet, gridCells } from '../canvas/assets/sheet';
import { boardPrompt } from '../canvas/assets/StoryboardPrompt';
import { readCardMedia } from '../project/project-backup';
import { discardImportedMedia, putMedia } from '../project/media-store';
import { MISSING_MEDIA } from '../project/project';
import { mentionNames, resolveMentions } from '../generation/mentions';
import { supportsReferences } from '../generation/consistency';
import { quote } from '../generation/pricing';
import { castInText, pictureRoom, planPictures } from '../world/cast';
import type { WorldLibrary } from '../world/world-library';
import { frameLine } from './input-versions';
import { shotText } from './shot-directions';

export const minSide = (count: number) => Math.max(2, Math.ceil(Math.sqrt(count)));

/** Each cell has a fixed row/column. Number the shared inputs once for the whole request. */
export function planGrid(
  shots: Card[],
  side: number,
  project: ProjectState,
  config: AIConfig,
  library: WorldLibrary | null,
) {
  if (shots.length < 2 || side < minSide(shots.length) || side > 8 || !Number.isInteger(side))
    throw new Error(msg('请选择 2 到 64 个待生成的分镜。', 'Choose 2 to 64 pending shots.'));
  const refs = supportsReferences(config.provider)
    ? shots.flatMap(shot => sentReferences(shot, project).cards)
    : [];
  const references = [...new Map(refs.map(card => [card.id, card])).values()].filter(
    card => card.kind === 'image' && !card.missingMedia,
  );
  const lines = shots.map(card => {
    const description = shotText(card.prompt ?? '', card.storyboard, 'image');
    const text = withTexts(description, linkedTexts(card, project.notes));
    if (card.label !== DRAFT_LABEL || !card.storyboard || !text.trim())
      throw new Error(
        msg(
          '只能选择有画面描述的待生成分镜。',
          'Select pending storyboard frames with descriptions.',
        ),
      );
    return resolveMentions(text, mentionNames(references, card)).replace(/\s+/g, ' ').trim();
  });
  const prompt = boardPrompt(lines.join('\n'), side, side);
  const hits = library ? castInText(prompt, project.world, library) : [];
  const room = pictureRoom({
    provider: config.provider,
    imageModel: config.imageModel,
    video: false,
    base: references.length,
  });
  const price = quote(config, 'image', references.length + planPictures(hits, room).picked.length);
  return { prompt, references, price };
}

/** Write every tile first. If cutting or storage fails leave both the paid master and drafts intact. */
export async function fillGrid(
  master: Card,
  shots: Card[],
  side: number,
  update: UpdateProject,
  original?: Blob,
) {
  const bitmap = await createImageBitmap(original ?? (await readCardMedia(master)));
  const media: string[] = [];
  try {
    const cells = gridCells(bitmap.width, bitmap.height, side, side).slice(0, shots.length);
    if (cells.length !== shots.length) throw new Error('Incomplete grid');
    const files = await cutSheet(bitmap, cells, master.name);
    for (const file of files) media.push(await putMedia(file));
    update(draft => {
      const targets = shots.map(shot => draft.cards.find(card => card.id === shot.id));
      if (
        !draft.cards.some(card => card.id === master.id) ||
        targets.some(
          (card, index) =>
            !card ||
            card.label !== DRAFT_LABEL ||
            !card.storyboard ||
            card.prompt !== shots[index].prompt ||
            JSON.stringify(card.storyboard) !== JSON.stringify(shots[index].storyboard),
        )
      )
        throw new Error('The storyboard changed');
      for (const [index, target] of targets.entries()) {
        const cell = cells[index];
        // Keep the original id, connections, timing, position and description. Only the master
        // has a generation timestamp, so the project counts precisely one paid image.
        Object.assign(target!, {
          src: MISSING_MEDIA,
          mediaId: media[index],
          missingMedia: true,
          mimeType: 'image/png',
          size: `${cell.w}x${cell.h}`,
          label: msg('宫格分镜', 'Storyboard cell'),
          cast: master.cast,
          lineAtGeneration: frameLine(shots[index]),
        });
      }
    });
  } catch (error) {
    await Promise.allSettled(media.map(id => discardImportedMedia(id)));
    throw error;
  } finally {
    bitmap.close();
  }
}
