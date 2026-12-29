import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

// Public assets bypass Rollup. Read just this build's public inputs, never
// dist/, which may also contain older chunks after a cache restore.
function publicFiles(root: string): string[] {
  const dir = lstatSync(root, { throwIfNoEntry: false });
  if (!dir) return [];
  if (!dir.isDirectory()) throw new Error(`无效的 public 目录：${root}`);
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (entry.isDirectory()) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isFile()) throw new Error(`无效的 public 文件：${file}`);
    files.push(path.relative(root, file).split(path.sep).join('/'));
  }
  return files;
}

export function buildFiles(): Plugin {
  let publicDir = '';
  let assets: string[] = [];
  return {
    name: 'frameout:build-files',
    apply: 'build',
    configResolved(config) {
      if (config.build.copyPublicDir) publicDir = config.publicDir;
    },
    buildStart() {
      assets = publicDir ? publicFiles(publicDir) : [];
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const files = [...new Set([...assets, ...Object.keys(bundle)])].sort();
        this.emitFile({
          type: 'asset',
          fileName: '.frameout-files.json',
          source: JSON.stringify(files),
        });
      },
    },
  };
}
