import { billedCharacters, voiceFen, isTeamBilling } from '@frameout/shared';
import { backend } from './account.ts';
import type { Settings } from './config.ts';
import { failure, type FetchImpl, type Reply } from './relay.ts';

export type Line = { text: string; voice: string; rate: number };
type Result = Buffer | Reply;
const missing = () =>
  failure(503, 'VOICE_UNAVAILABLE', '帧外账号暂时无法配音，请改用自己的豆包语音 Key');
const uncertain = () =>
  failure(502, 'VOICE_UNCERTAIN', '配音结果或扣款状态待确认，请先查余额和账单，未自动重试');

export function voiceBilling(settings: Settings, fetchImpl: FetchImpl) {
  const { voicePlatformKey: key, accountApi, markup, cloudUrl } = settings;
  const enabled = !!key && !!accountApi && Number.isFinite(markup) && markup >= 1;

  async function price() {
    if (accountApi || !cloudUrl) return { markup: enabled ? markup : null };
    try {
      const reply = await fetchImpl(cloudUrl + '/api/voice/rate', {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (reply.ok) {
        const data = (await reply.json()) as { markup?: unknown };
        if (typeof data.markup === 'number' && Number.isFinite(data.markup) && data.markup >= 1)
          return { markup: data.markup };
      }
    } catch {
      /* No paid preview until the account service quotes a price. */
    }
    return { markup: null };
  }

  async function charge(
    line: Line,
    quoted: unknown,
    authorization: string | undefined,
    synthesize: (key: string) => Promise<Result>,
    teamBilling?: unknown,
  ): Promise<Result> {
    if (!authorization?.startsWith('Bearer '))
      return failure(401, 'SIGNED_OUT', '请先登录帧外账号');
    if (teamBilling !== undefined && !isTeamBilling(teamBilling))
      return failure(400, 'BAD_TEAM_BILLING', '请重新选择项目付款来源');
    if (!accountApi) {
      if (!cloudUrl) return missing();
      try {
        const reply = await fetchImpl(cloudUrl + (teamBilling ? '/api/voice/team' : '/api/voice'), {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify({
            account: true,
            text: line.text,
            voice: line.voice,
            speed: line.rate,
            quoted,
            teamBilling,
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(100_000),
        });
        if (!reply.ok) return { status: reply.status, body: await reply.text() };
        if (!reply.headers.get('content-type')?.startsWith('audio/mpeg')) return uncertain();
        return Buffer.from(await reply.arrayBuffer());
      } catch {
        return uncertain();
      }
    }
    if (!enabled || !key) return missing();
    if (!line.voice.endsWith('_uranus_bigtts'))
      return failure(400, 'VOICE_UNKNOWN', '请选择豆包语音 2.0 或 3.0 的音色');
    const fen = voiceFen(line.text, line.voice, markup);
    if (quoted !== fen || !Number.isSafeInteger(fen) || fen < 1)
      return failure(409, 'VOICE_PRICE_CHANGED', '配音价格有变化，请重新打开配音窗口确认');
    const chars = billedCharacters(line.text, line.voice);
    const held = await backend(
      settings,
      fetchImpl,
      'POST',
      teamBilling ? '/holds/team' : '/holds',
      {
        authorization,
        body: {
          amount_fen: fen,
          team_billing: teamBilling,
          detail: '配音 · ' + chars + ' 个计费字符',
        },
      },
    );
    if (!held.ok) return { status: held.status, body: await held.text() };
    const { hold_id: id } = (await held.json()) as { hold_id: number };
    if (!Number.isSafeInteger(id) || id < 1) return uncertain();

    // Never retry synthesis. A failed finish stays with the account service's hold sweeper.
    const result = await synthesize(key).catch(uncertain);
    const ok = Buffer.isBuffer(result) && !!result.length;
    const settled = await backend(
      settings,
      fetchImpl,
      'POST',
      '/holds/' + id + (ok ? '/settle' : '/void'),
      {
        body: ok ? {} : undefined,
      },
    ).catch(() => null);
    if (!settled?.ok) return uncertain();
    if (ok) return result;
    return failure(
      502,
      'VOICE_GENERATION_FAILED',
      '配音未成功，冻结的金额已退回。请检查音色或稍后再试',
    );
  }
  return { price, charge };
}
