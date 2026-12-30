import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { readApiFileLimit } from './engine-config.ts';

const caddy = readFileSync(new URL('../../../deploy/Caddyfile', import.meta.url), 'utf8')
  .replace(/#.*$/gm, '')
  .replace(/\s+/g, ' ');
const mib = 1024 * 1024;

it('matches only the engine file POST, with or without its trailing slash', () => {
  expect(caddy).toContain('@engineUpload { method POST path /api/v1/files /api/v1/files/ }');
});

it('limits project media exceptions to real IDs, POST and media types', () => {
  expect(caddy).toContain(
    '@projectMedia { method POST path_regexp project (?i)^/api/v1/projects/[a-z0-9]{1,40}/media/?$ header_regexp media Content-Type (?i)^(image|video|audio)/ }',
  );
});

it('permits binary saves and migration copies without changing purge or JSON limits', () => {
  expect(caddy).toContain(
    '@storagePut { method PUT path_regexp save (?i)^/api/storage/[a-z0-9_.:-]{1,160}/?$ header Content-Type application/octet-stream }',
  );
  expect(caddy).toContain(
    '@storageCreate { method POST path_regexp create (?i)^/api/storage/(media-[a-z0-9_-]{1,115}|frameout-project-[a-z0-9]{1,40})/create/?$ header Content-Type application/octet-stream }',
  );
});

it('uses mutually exclusive request limits so the default cannot cap an upload', () => {
  const limits = [
    ...caddy.matchAll(/handle(?: (\S+))? \{ request_body \{ max_size (\d+) \} \}/g),
  ].map(([, matcher, bytes]) => [matcher, Number(bytes)]);
  expect(limits).toEqual([
    ['@engineUpload', readApiFileLimit() * mib],
    ['@projectMedia', 100 * mib],
    ['@storagePut', 110 * mib],
    ['@storageCreate', 110 * mib],
    ['/api/account/teams/*/episodes/*/deliver', 101 * mib],
    ['/api/account/shares', 300 * mib],
    [undefined, 16 * mib],
  ]);
  expect(caddy.match(/\brequest_body\b/g)).toHaveLength(limits.length);
});
