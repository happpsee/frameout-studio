import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { checkCodeMap } from './check-code-map.mts';

test('the code map points to existing sources, headings and focused tests', () => {
  const map = readFileSync('CODE-MAP.md', 'utf8');
  const issues = checkCodeMap(map);
  assert.equal(issues.length, 0, issues.join('\n'));
});

test('reports moved sources and missing headings with the map line numbers', () => {
  const errors = checkCodeMap(
    [
      '[valid](package.json) [absent](apps/web/src/no-such-file.ts)',
      '[stale](deploy/README.md#no-such-title) [online](https://example.test/no-fetch)',
      '## 跟一个操作',
      '[here](#跟一个操作)',
    ].join('\n'),
  );
  assert.deepEqual(errors, [
    'CODE-MAP.md:1 apps/web/src/no-such-file.ts',
    'CODE-MAP.md:2 deploy/README.md#no-such-title',
  ]);
});

test('resolves examples under the selected workspace without running any commands', context => {
  const dir = mkdtempSync(path.join(tmpdir(), 'frameout-map-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, body] of Object.entries({
    'apps/web/package.json': '{"name":"@frameout/web"}',
    'packages/service/package.json': '{"name":"@frameout/server"}',
    'apps/web/src/fixture.test.ts': '',
    'apps/api/tests/fixture.py': '',
  })) {
    const dest = path.join(dir, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, body);
  }
  const errors = checkCodeMap(
    [
      '```bash',
      'pnpm --filter @frameout/web exec vitest run --maxWorkers=2 src/fixture.test.ts src/moved.test.tsx',
      'pnpm --filter @frameout/server exec vitest run src/fixture.test.ts',
      '(cd apps/api && uv run pytest -q tests/fixture.py tests/moved.py)',
      'exit 1',
      '```',
      '```mermaid',
      'demo["[label](missing)"]',
      '```',
    ].join('\n'),
    dir,
  );
  assert.deepEqual(errors, [
    'CODE-MAP.md:2 apps/web/src/moved.test.tsx',
    'CODE-MAP.md:3 packages/service/src/fixture.test.ts',
    'CODE-MAP.md:4 apps/api/tests/moved.py',
  ]);
});
