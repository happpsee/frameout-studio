import { PRIVACY_MESSAGE } from '@frameout/shared';
import { expect, it } from 'vitest';
import type { Card } from '../../types';
import { refusedFrame } from './privacy-redraw';

const now = Date.parse('2026-12-06T00:00:00Z');
const frame = (extra: Partial<Card> = {}): Card => ({
  id: 'f',
  x: 0,
  y: 0,
  name: 'f',
  src: 'f',
  kind: 'image',
  ...extra,
});
const video = (error: string) =>
  ({
    id: 'v',
    x: 0,
    y: 0,
    name: 'v',
    src: '',
    kind: 'video',
    sourceId: 'f',
    job: { id: '1', provider: 'ark', status: 'failed', error, prompt: '', config: {} },
  }) as Card;
const reason = (card: Card, error = PRIVACY_MESSAGE) =>
  refusedFrame(video(error), [card], now)?.reason;

it('says why the first frame was refused: a photo, another service, or too old', () => {
  expect(reason(frame())).toMatch(/^首帧是上传的照片/);
  expect(reason(frame({ provider: 'openai', generatedAt: '2026-12-01T00:00:00Z' }))).toMatch(
    /^首帧不是用火山方舟画的/,
  );
  expect(reason(frame({ provider: 'ark', generatedAt: '2026-10-01T00:00:00Z' }))).toMatch(
    /^首帧是 30 天前画的/,
  );
  expect(reason(frame(), '请求超时')).toBeUndefined();
});
