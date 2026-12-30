import { msg } from '../../i18n';
import { isAccountKey, isProviderId, PROVIDERS } from '@frameout/shared';
import type { AIConfig, GenerationMode, Workflow, WorkflowStep } from '../../types';
import {
  ACCOUNT_VIDEO_SERVICES,
  klingKeyValue,
  minimaxKeyValue,
  sourced,
  usesAccount,
  viduKeyValue,
  wanKeyValue,
} from '../../shell/settings/account';
import { startingProfile } from '../../shell/settings/preferences';
import { sameConnection, stepInputs } from './workflow-inputs';
import { configuredQuote, requestedVideoModel } from './pricing';

const videoKeys = {
  dashscope: wanKeyValue,
  kling: klingKeyValue,
  minimax: minimaxKeyValue,
  vidu: viduKeyValue,
};

/** A saved recipe sets the model and endpoint. Payment comes only from the chosen account
 * or that endpoint's own key. A saved URL must never redirect a service's credential. */
function templateConnection(
  saved: Workflow['config'],
  mode: GenerationMode,
  active: AIConfig,
): AIConfig | undefined {
  const { provider } = saved;
  if (!isProviderId(provider)) return;
  const official = PROVIDERS[provider].baseUrl;
  const trusted = Boolean(official && saved.baseUrl?.replace(/\/+$/, '') === official);
  const account = usesAccount(mode);
  let key = '';
  let quotedMarkup: number | undefined;
  let transport: AIConfig['transport'] = 'proxy';
  if (account) {
    const allowed =
      mode === 'image' ? provider === 'ark' : ACCOUNT_VIDEO_SERVICES.some(id => id === provider);
    if (!allowed || !trusted) return;
    ({ key, quotedMarkup } = sourced(active, mode));
  } else if (mode === 'video' && Object.hasOwn(videoKeys, provider)) {
    if (!trusted) return;
    key = videoKeys[provider as keyof typeof videoKeys]();
  } else if (provider === 'manifest') {
    const selected = sourced(active, mode);
    if (mode !== 'video' || !sameConnection(saved, selected)) return;
    key = selected.key;
  } else if (sameConnection(saved, active)) {
    key = active.key;
    transport = active.transport;
  } else if (provider === 'ark' && trusted) {
    key = startingProfile('ark').key;
  }
  if (!key || isAccountKey(key) !== account) return;
  return {
    ...saved,
    key,
    transport,
    quotedMarkup,
    teamBilling: account ? active.teamBilling : undefined,
  };
}

export function templateSettings(
  saved: Workflow['config'],
  step: Pick<WorkflowStep, 'mode' | 'inputs' | 'dependsOn'>,
) {
  if (step.mode !== 'video') return saved;
  const fromText = !step.dependsOn && !step.inputs?.some(input => input.role === 'firstFrame');
  return { ...saved, videoModel: requestedVideoModel(saved, fromText) };
}

function stepConnection(run: Workflow, step: WorkflowStep, active: AIConfig) {
  const saved = step.config ?? run.config;
  if (run.templateName) return templateConnection(templateSettings(saved, step), step.mode, active);
  return active.key && sameConnection(saved, active) ? { ...saved, key: active.key } : undefined;
}

export function samePayer(a: AIConfig['teamBilling'], b: AIConfig['teamBilling']) {
  return a?.team_id === b?.team_id && a?.user_id === b?.user_id && a?.project_id === b?.project_id;
}

/** Keep consent in memory only. Recheck after each asynchronous save, before paying. */
export function approveConnections(run: Workflow, active: AIConfig) {
  const approved = new Map<string, AIConfig>();
  function payer(step: WorkflowStep, connection: AIConfig) {
    return run.templateName ? connection : sourced(connection, step.mode);
  }
  for (const step of run.steps) {
    const connection = stepConnection(run, step, active);
    if (connection) approved.set(step.id, payer(step, connection));
  }
  return (step: WorkflowStep, current: AIConfig) => {
    if (usesAccount(step.mode) && !samePayer(active.teamBilling, current.teamBilling)) return;
    const connection = stepConnection(run, step, current);
    const expected = approved.get(step.id);
    if (!connection || !expected) return;
    const actual = payer(step, connection);
    if (
      !actual.key ||
      actual.key !== expected.key ||
      // A submitted video can still be polled after a price change.
      (!step.outputCardId && actual.quotedMarkup !== expected.quotedMarkup) ||
      !sameConnection(expected, actual)
    )
      return;
    return connection;
  };
}

export function connectionNotice(workflow: Workflow, next: WorkflowStep, active: AIConfig) {
  const config = next.config ?? workflow.config;
  return !workflow.templateName && !active.key
    ? msg('镜头计划需要先连接生成服务。', 'Connect a generation provider to run the shot plan.')
    : msg(
        '请核对付款方式、供应商和 API 地址：',
        'Check payment source, provider and API address: ',
      ) +
        config.provider +
        ' · ' +
        config.baseUrl;
}

export function templateQuote(step: WorkflowStep, pictures = 0) {
  const inputs = stepInputs(step);
  return step.config
    ? configuredQuote(
        step.config,
        step.mode,
        inputs.filter(i => i.role === 'reference').length + pictures,
        !inputs.some(i => i.role === 'firstFrame'),
      )
    : null;
}
