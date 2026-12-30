// Verify the files Turbo actually hashes, including dependencies with no executable script.
// Running in dry mode avoids editing sources or filling the build cache to test invalidation.
import { readFileSync } from 'node:fs';
import path from 'node:path';

interface Task {
  taskId: string;
  directory: string;
  inputs: Record<string, string>;
  dependencies: string[];
}

const { tasks } = JSON.parse(readFileSync(0, 'utf8')) as { tasks: Task[] };
const graph = new Map(tasks.map(task => [task.taskId, task]));
function tracks(id: string, file: string, seen = new Set<string>()): boolean {
  const task = graph.get(id);
  if (!task || seen.has(id)) return false;
  seen.add(id);
  const relative = path.relative(task.directory, file).split(path.sep).join('/');
  return (
    Object.hasOwn(task.inputs, relative) || task.dependencies.some(dep => tracks(dep, file, seen))
  );
}

function check(pkg: string, steps: string[], files: string[]) {
  for (const step of steps) {
    const id = '@frameout/' + pkg + '#' + step;
    for (const file of files) {
      if (!tracks(id, file)) throw new Error(id + ' 未跟踪缓存输入 ' + file);
    }
  }
}

const steps = ['build', 'test', 'typecheck'];
check('web', steps, [
  'packages/shared/src/index.ts',
  'plugins/frameout/skills/frameout-prompt/rules.md',
]);
check('server', steps, ['apps/mcp/src/http.ts', 'apps/web/src/headless/project-ops.ts']);
check('server', ['test', 'typecheck'], ['tools/check-cloud.mts']);
check(
  'server',
  ['test'],
  [
    'compose.yaml',
    'deploy/Caddyfile',
    'apps/api/src/frameout_api/main.py',
    'apps/api/src/frameout_api/wallet.py',
    'apps/api/scripts/top_up.py',
    'apps/api/pyproject.toml',
    'apps/api/uv.lock',
    'apps/api/.python-version',
  ],
);
check('desktop', steps, ['apps/server/src/cloud-origin.ts']);
