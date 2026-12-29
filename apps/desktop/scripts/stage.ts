import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const manifest = '.frameout-files.json';

// A restored dist/ may contain unrelated files or links. Check every component,
// including the root and the manifest itself, before following a path.
function regularFile(source: string, name: string): string {
  const parts = name.split('/');
  let file = source;
  for (const part of parts) {
    if (!part || /[\\:\0]|[. ]$/.test(part)) throw new Error(`不安全的构建路径：${name}`);
    if (!lstatSync(file, { throwIfNoEntry: false })?.isDirectory())
      throw new Error(`无效的构建目录：${file}，请重新运行 pnpm build:desktop`);
    file = path.join(file, part);
  }
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile())
    throw new Error(`缺少普通文件：${file}，请重新运行 pnpm build:desktop`);
  return file;
}

function stage(source: string, destination: string, files: string[]): void {
  // Only populate a new directory in the packager's private temporary workspace.
  mkdirSync(destination);
  for (const name of files) {
    const input = regularFile(source, name);
    const output = path.join(destination, name);
    mkdirSync(path.dirname(output), { recursive: true });
    copyFileSync(input, output, constants.COPYFILE_EXCL);
  }
}

export function stageFrontend(source: string, destination: string): void {
  const files: unknown = JSON.parse(readFileSync(regularFile(source, manifest), 'utf8'));
  if (
    !Array.isArray(files) ||
    !files.includes('index.html') ||
    files.some(file => typeof file !== 'string' || file.toLowerCase() === manifest)
  )
    throw new Error('无效的前端构建清单，请重新运行 pnpm build:desktop');
  stage(source, destination, files);
}

export function stageDesktop(source: string, destination: string): void {
  stage(source, destination, ['main.cjs', 'preload.cjs', 'server.cjs']);
}
