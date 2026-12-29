import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { stageDesktop, stageFrontend } from './stage.ts';

const manifest = '.frameout-files.json';
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'frameout-stage-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  const target = path.join(root, 'target');
  mkdirSync(dist);
  function write(file: string, content = file) {
    const absolute = path.join(dist, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
  return { root, dist, target, write };
}

it('stages only the current build, including public files, lazy chunks, worker and fonts', () => {
  const { dist, target, write } = fixture();
  const current = [
    'index.html',
    'assets/index-new.js',
    'assets/Studio-new.js',
    'assets/ThemeToggle-new.css',
    'assets/pdf.worker-new.mjs',
    'assets/cmaps/example.bcmap',
    'assets/font.woff2',
    'assets/favicon.svg',
  ];
  const stale = ['assets/Studio-old.js', 'assets/index-old.css', 'other.txt'];
  for (const file of [...current, ...stale]) write(file);
  write(manifest, JSON.stringify(current));
  stageFrontend(dist, target);
  for (const file of current) expect(readFileSync(path.join(target, file), 'utf8')).toBe(file);
  for (const file of [...stale, manifest]) {
    expect(existsSync(path.join(target, file))).toBe(false);
    expect(existsSync(path.join(dist, file))).toBe(true);
  }
});

it('stages only the three desktop bundles', () => {
  const { dist, target, write } = fixture();
  const current = ['main.cjs', 'preload.cjs', 'server.cjs'];
  for (const file of [...current, 'unused.cjs']) write(file);
  stageDesktop(dist, target);
  expect(readdirSync(target).sort()).toEqual(current);
});

it.each([
  undefined,
  '{',
  '{}',
  '[]',
  '["index.html", false]',
  '["index.html", "missing.js"]',
  '["index.html", ".FRAMEOUT-FILES.JSON"]',
  '["index.html", ".frameout-files.json"]',
])('fails closed for a missing or invalid file list (%s)', content => {
  const { dist, target, write } = fixture();
  write('index.html');
  if (content) write(manifest, content);
  expect(() => stageFrontend(dist, target)).toThrow();
});

it.each([
  '../outside',
  '/outside',
  'assets/../../outside',
  'assets\\..\\outside',
  'C:/outside',
  'assets//file',
  'assets/./file',
  'file:stream',
])('rejects unsafe file name %s', file => {
  const { dist, target, write } = fixture();
  write('index.html');
  write('../outside');
  write(manifest, JSON.stringify(['index.html', file]));
  expect(() => stageFrontend(dist, target)).toThrow(/路径/);
});

it('rejects links to other directories in the source and refuses an existing destination', () => {
  const { root, dist, target, write } = fixture();
  write('index.html');
  write('../outside/file');
  write(manifest, JSON.stringify(['index.html', 'assets/file']));
  symlinkSync(path.join(root, 'outside'), path.join(dist, 'assets'), 'junction');
  expect(() => stageFrontend(dist, target)).toThrow();
  symlinkSync(dist, path.join(root, 'linked'), 'junction');
  write(manifest, JSON.stringify(['index.html']));
  expect(() => stageFrontend(path.join(root, 'linked'), path.join(root, 'other'))).toThrow();
  const existing = path.join(root, 'existing');
  symlinkSync(path.join(root, 'outside'), existing, 'junction');
  expect(() => stageFrontend(dist, existing)).toThrow();
  expect(readdirSync(existing)).toEqual(['file']);
});

it.skipIf(process.platform === 'win32').each([manifest, 'index.html'])(
  'rejects a file symlink at %s',
  link => {
    const { root, dist, target, write } = fixture();
    const files: Record<string, string> = {
      [manifest]: JSON.stringify(['index.html']),
      'index.html': 'content',
    };
    for (const [name, value] of Object.entries(files)) {
      if (name !== link) write(name, value);
    }
    write('../outside', files[link]);
    symlinkSync(path.join(root, 'outside'), path.join(dist, link));
    expect(() => stageFrontend(dist, target)).toThrow();
  },
);
