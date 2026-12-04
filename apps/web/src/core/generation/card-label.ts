import { getLocale } from '../../i18n';

// Job detection and old project files use the original labels. Only translate the display value.
const labels: Readonly<Record<string, string>> = {
  'AI 生成图片': 'AI image',
  'AI 生成视频': 'AI video',
  图片生成中: 'Generating image',
  视频任务: 'Video task',
  图片生成失败: 'Image generation failed',
};

export function generationLabel(label: string): string {
  if (getLocale() !== 'en') return label;
  if (Object.hasOwn(labels, label)) return labels[label];
  const refs = /^AI 生成图片 · 参考 (\d+)$/.exec(label);
  return refs ? `AI image · References: ${refs[1]}` : label;
}
