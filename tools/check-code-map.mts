import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

function workspaces(root: string) {
  const dirs = new Map<string, string>();
  for (const parent of ['apps', 'packages']) {
    for (const entry of readdirSync(path.join(root, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = parent + '/' + entry.name;
      const manifest = path.join(root, dir, 'package.json');
      if (existsSync(manifest)) dirs.set(JSON.parse(readFileSync(manifest, 'utf8')).name, dir);
    }
  }
  return dirs;
}

// Only the plain headings used as anchors in CODE-MAP.md. Ignore fenced examples.
function headings(markdown: string) {
  const slugs = new Set<string>();
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith('```')) fenced = !fenced;
    if (fenced) continue;
    const heading = line.match(/^#{1,6}\s+(.+)$/)?.[1];
    if (heading)
      slugs.add(
        heading
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, '')
          .replaceAll(' ', '-'),
      );
  }
  return slugs;
}

/** Resolve local Markdown links and the explicit test paths in documented workspace commands.
 * Never execute examples or contact external sites. */
export function checkCodeMap(markdown: string, root = process.cwd()) {
  const errors: string[] = [];
  const roots = workspaces(root);
  const anchors = new Map([['CODE-MAP.md', headings(markdown)]]);
  function valid(target: string) {
    if (/^https?:\/\//i.test(target)) return true;
    const [file, anchor] = target.split('#');
    const location = file || 'CODE-MAP.md';
    const destination = path.resolve(root, location);
    const relative = path.relative(root, destination);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !existsSync(destination))
      return false;
    if (!anchor) return true;
    if (!location.endsWith('.md')) return false;
    if (!anchors.has(location)) anchors.set(location, headings(readFileSync(destination, 'utf8')));
    return anchors.get(location)?.has(anchor);
  }
  let fence: string | undefined;
  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    if (line.startsWith('```')) {
      fence = fence === undefined ? line.slice(3).trim() : undefined;
      continue;
    }
    const report = (target: string) => errors.push('CODE-MAP.md:' + (index + 1) + ' ' + target);
    if (fence === undefined) {
      for (const [, link] of line.matchAll(/\]\(([^)]+)\)/g)) if (!valid(link)) report(link);
      continue;
    }
    if (fence !== 'bash') continue;
    const vitest = line.match(/^pnpm --filter (\S+) exec vitest run (.+)$/);
    const pytest = line.match(/^\(cd (\S+) && uv run pytest (.+)\)$/);
    const command = vitest ?? pytest;
    if (!command) continue;
    const [, workspace, args] = command;
    const dir = vitest ? roots.get(workspace) : workspace;
    if (!dir) {
      report(workspace);
      continue;
    }
    for (const arg of args.split(/\s+/)) {
      if (arg.startsWith('-') || !arg) continue;
      const target = dir + '/' + arg;
      if (!valid(target)) report(target);
    }
  }
  return errors;
}
