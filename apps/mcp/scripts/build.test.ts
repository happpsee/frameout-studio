import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('includes the MCP entry point that the Claude plugin launches in cached build outputs', () => {
  const root = new URL('../../../', import.meta.url);
  const read = (file: string) => JSON.parse(readFileSync(new URL(file, root), 'utf8'));
  const plugin = read('plugins/frameout/.mcp.json');
  const [entry] = plugin.mcpServers.frameout.args as string[];
  const bundle = entry.replace('${CLAUDE_PLUGIN_ROOT}', '$TURBO_ROOT$/plugins/frameout');
  const { tasks } = read('turbo.json');
  const task = tasks['@frameout/mcp#build'] ?? tasks.build;
  expect(task.outputs).toContain(bundle);
});
