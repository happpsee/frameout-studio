// AI 生成设定图: for an asset with words and no picture (a character the script breakdown added,
// say), the director writes a design-sheet prompt from what is written about it and Seedream
// draws it; the picture goes into that look, so every shot that names it brings it in.
import { createClient } from '@frameout/shared';
import { useSyncExternalStore } from 'react';
import { accountSnapshot, sourced, subscribeAccount } from '../../shell/settings/account';
import { msg } from '../../i18n';
import type { AIConfig } from '../../types';
import { askDirector, worldBrief } from '../director/director-brain';
import { readOptimized } from '../generation/prompt-optimizer';
import rules from '../../../../../plugins/frameout/skills/frameout-prompt/rules.md?raw';
import {
  setLookImage,
  type AssetKind,
  type AssetLook,
  type WorldAsset,
  type WorldLibrary,
} from './world-library';

const SHEET: Record<AssetKind, string> = {
  character:
    '同一角色的正面、侧面、背面三视图，纯白背景，全身站姿，角色设计稿，三个视图并排、大小一致',
  prop: '道具设定图：纯白背景，正面和侧面两个角度并排，细节和材质清晰',
  scene: '场景概念图：全景，平视，画面里不出现人物，交代空间结构、光线和氛围',
  style: '风格样张：用这种风格画一个简单的街景，用来统一全片的画风',
};

/** What the director is asked: the asset in its look, as the world describes it. */
function request(asset: WorldAsset, look: AssetLook, brief: string) {
  return [
    `为下面这个${asset.kind === 'character' ? '角色' : '设定'}写一条 Seedream 生图提示词，用来做设定图：${SHEET[asset.kind]}。`,
    '只写外观，不写剧情；描述里没说的外观可以按世界设定合理补全，但不要和描述冲突。',
    brief,
    `名字：${asset.name}`,
    asset.description && `描述：${asset.description}`,
    asset.looks.length > 1 &&
      `造型：${look.name}${look.description ? `，${look.description}` : ''}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Keep the payment choices shown at confirmation for this whole batch, without retaining keys. */
export function useSheetPaymentCheck() {
  const { sessionId, sources, view } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  const account = sources.image === 'account' || sources.director === 'account';
  const markup = view?.modelMarkup;
  return () => {
    const current = accountSnapshot();
    if (
      current.sources.image !== sources.image ||
      current.sources.director !== sources.director ||
      (account && (current.sessionId !== sessionId || current.view?.modelMarkup !== markup))
    )
      throw new Error(
        msg(
          '付款方式、账号或价格已变化，已暂停绘制。请重新确认后再试。',
          'Payment method, account or price changed. Drawing stopped. Review before trying again.',
        ),
      );
  };
}

/** Draws the look's sheet and keeps it as the look's main picture. */
export async function generateSheet(o: {
  config: AIConfig;
  checkPayment: () => void;
  model: string;
  asset: WorldAsset;
  look: AssetLook;
  library: WorldLibrary;
  signal?: AbortSignal;
}) {
  const world = { id: o.asset.worldId, cast: [] };
  const brief = worldBrief(world, o.library, '');
  o.checkPayment();
  const { prompt } = readOptimized(
    await askDirector({
      config: o.config,
      model: o.model,
      system: rules,
      prompt: request(o.asset, o.look, brief),
      signal: o.signal,
    }),
  );
  o.checkPayment();
  const result = await createClient(sourced(o.config, 'image')).generateImage({
    prompt,
    signal: o.signal,
  });
  const blob = await (await fetch(result.src)).blob();
  if (!blob.type.startsWith('image/'))
    throw new Error(msg('没有拿到图片，请再试一次', 'No picture came back. Try again.'));
  await setLookImage(o.asset.id, o.look.id, '', blob);
  return prompt;
}
