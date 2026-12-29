import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('allows password sign-in on legacy servers without an OIDC config route', async () => {
  const { oidcConfig } = await import('./oidc');
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
  expect(await oidcConfig()).toEqual({ enabled: false, name: '', only: false });
});

it('does not cache a transient failure as a password-only site', async () => {
  const { oidcConfig } = await import('./oidc');
  const config = { enabled: true, name: 'Studio', only: true, password_disabled: true };
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json(config));
  vi.stubGlobal('fetch', request);
  await expect(oidcConfig()).rejects.toThrow();
  expect(await oidcConfig()).toEqual(config);
  expect(await oidcConfig()).toEqual(config);
  expect(request).toHaveBeenCalledTimes(2);
});
