import { expect, it } from 'vitest';
import { callbacks, signature } from './callbacks.ts';
import type { FetchImpl } from './relay.ts';

it('signs the event and tries again until the receiver takes it', async () => {
  const tries: { body: string; signed: string }[] = [];
  const receiver: FetchImpl = async (_url, init) => {
    const headers = init.headers as Record<string, string>;
    tries.push({ body: String(init.body), signed: headers['x-frameout-signature']! });
    return new Response(null, { status: tries.length === 1 ? 500 : 204 });
  };
  const post = callbacks('secret', receiver, [0, 1, 1]);
  expect(await post('https://corp.test/hook', { type: 'task', data: { id: 't1' } })).toBe(true);
  expect(tries).toHaveLength(2);
  // The receiver checks it with the shared secret.
  const { body, signed } = tries[1]!;
  const seconds = Number(/^t=(\d+),/.exec(signed)![1]);
  expect(signed).toBe(signature('secret', seconds, body));
  expect(JSON.parse(body)).toEqual({ type: 'task', data: { id: 't1' } });
});
