import { getLocale } from '../../i18n';
import { displayProviderError } from './provider-error-text';

// Workflow history is persisted. Keep earlier events readable after changing the UI language
// without writing translated strings back to the project or touching upstream error details.
const events: Readonly<Record<string, string>> = {
  '已暂停：正在生成的镜头会完成并保留，之后不再开始新镜头':
    'Plan paused. Active shots will finish and be kept. No more shots will start.',
  开始执行镜头计划: 'Started the shot plan',
  已由用户确认重试此步骤: 'Retry confirmed for this step',
  镜头计划已完成: 'Shot plan complete',
  计划等待处理失败或中断的步骤: 'Waiting for failed or interrupted steps to be resolved',
  '步骤完成，结果已加入画布': 'Step complete. The result is on the canvas.',
  开始生成图片: 'Started image generation',
  开始查询原视频任务: 'Resumed polling the original video task',
  开始生成视频: 'Started video generation',
};

export function workflowEventText(message: string): string {
  if (getLocale() !== 'en') return message;
  if (Object.hasOwn(events, message)) return events[message];
  const planned = /^已编排 (\d+) 个步骤，等待开始$/.exec(message);
  if (planned) return `Planned ${planned[1]} steps. Ready to start.`;
  return displayProviderError(message);
}
