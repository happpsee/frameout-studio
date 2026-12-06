// 局部修改: change part of a picture and keep the rest. The models take no mask, so the picture
// goes with a copy where the part to change is painted red, and the prompt says what red means.
// The new picture is made beside the old one, which stays as it was.
import { msg } from '../../i18n';
import type { Card } from '../../types';

/** Quick changes to the whole picture, for when nothing is painted. */
export const PART_PRESETS: { group: string; items: { label: string; ask: string }[] }[] = [
  {
    group: msg('打光', 'Light'),
    items: [
      {
        label: msg('伦勃朗光', 'Rembrandt'),
        ask: '改成伦勃朗光：主光从侧上方来，脸的暗侧颧骨下有一块三角形亮斑',
      },
      {
        label: msg('逆光轮廓', 'Rim light'),
        ask: '改成逆光：光从人物身后来，头发和肩膀有一圈亮边，脸稍暗',
      },
      {
        label: msg('柔和窗光', 'Window light'),
        ask: '改成柔和的窗光：光从画面一侧的窗户进来，过渡柔和',
      },
      {
        label: msg('霓虹夜色', 'Neon night'),
        ask: '改成夜晚的霓虹光：品红和青色的灯光打在人物和环境上',
      },
    ],
  },
  {
    group: msg('表情', 'Expression'),
    items: [
      { label: msg('平静', 'Calm'), ask: '把人物的表情改成平静、放松' },
      { label: msg('微笑', 'Smile'), ask: '把人物的表情改成自然的微笑' },
      { label: msg('激动', 'Excited'), ask: '把人物的表情改成激动，眼睛睁大，嘴微张' },
      { label: msg('冷淡', 'Cold'), ask: '把人物的表情改成冷淡、疏离，眼神不看镜头' },
    ],
  },
  {
    group: msg('角度', 'Angle'),
    items: [
      { label: msg('侧面', 'Profile'), ask: '换成从人物侧面看过去的角度，人物和场景不变' },
      { label: msg('俯拍', 'High angle'), ask: '换成从高处往下拍的俯拍角度，人物和场景不变' },
      { label: msg('仰拍', 'Low angle'), ask: '换成从低处往上拍的仰拍角度，人物和场景不变' },
    ],
  },
];

/**
 * What the model is told, with the marked copy (`painted`) or without. The ask comes first: the
 * new card is named from the prompt's start.
 */
export function partPrompt(ask: string, painted: boolean) {
  return painted
    ? `${ask}。只改这一处：图1是原图，图2是同一张图，红色涂抹的地方就是要改的区域。在图1的基础上只改红色涂抹的区域；红色只是标记，结果里不要有红色；其余地方的人物长相、衣服、构图、光线和颜色都和图1完全一样。`
    : `${ask}。在原图的基础上改，人物长相、衣服、场景和画风保持和原图一致。`;
}

/** The picture with the painted part laid over it in red, as the model's second image. */
export async function markedCopy(src: string, mask: HTMLCanvasElement): Promise<Blob> {
  const bitmap = await createImageBitmap(await (await fetch(src)).blob());
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  context.globalAlpha = 0.6;
  context.drawImage(mask, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('标记图没能生成'))),
      'image/png',
    ),
  );
}

/** The generation that makes the new picture beside `card`. */
export function partRequest(card: Card, ask: string, marked: Blob | null) {
  const references = [card];
  if (marked)
    references.push({
      ...card,
      id: `${card.id}-marked`,
      name: msg(`${card.name}（标出要改的地方）`, `${card.name} (marked)`),
      src: URL.createObjectURL(marked),
    });
  return {
    prompt: partPrompt(ask, Boolean(marked)),
    mode: 'image' as const,
    near: card,
    references,
  };
}
