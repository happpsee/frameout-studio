import process from 'node:process';

// Compose always configures an account backend. Standalone images may serve the UI alone.
const endpoint = process.env.FRAMEOUT_ACCOUNT_API_URL ? 'ready' : 'health';
const port = Number(process.env.PORT || 8000);
try {
  const response = await globalThis.fetch(`http://127.0.0.1:${port}/api/${endpoint}`, {
    signal: globalThis.AbortSignal.timeout(4000),
    redirect: 'error',
  });
  if (response.status !== 200 || (await response.json())?.status !== 'ok') process.exitCode = 1;
} catch {
  // Docker stores healthcheck output. Never print response bodies or connection details.
  process.exitCode = 1;
}
