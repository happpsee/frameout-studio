// A render record can resume a job, send a callback or release a project's private files.
// Check persisted values before doing any of those things, and leave damaged records in place.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Render } from './renders.ts';
import { readSpec, snapshotFiles, type Overlay } from './spec.ts';

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const number = (value: unknown, max: number): value is number =>
  typeof value === 'number' && value >= 0 && value <= max;
const fileId = (value: unknown): value is string =>
  typeof value === 'string' && /^file_[0-9a-f]{24}$/.test(value);

function overlay(value: unknown): value is Overlay {
  return (
    object(value) &&
    object(value.source) &&
    fileId(value.source.file) &&
    number(value.from, 36000) &&
    number(value.at, 36000) &&
    number(value.length, 36000) &&
    value.length > 0 &&
    number(value.volume, 1) &&
    number(value.fadeIn, value.length) &&
    number(value.fadeOut, value.length) &&
    typeof value.replace === 'boolean'
  );
}

// readSpec accepts public input. Project renders also persist overlays and private file IDs
// which a public request must never be allowed to supply.
function recordedSpec(raw: unknown) {
  if (!object(raw)) return;
  const spec = readSpec(raw);
  const { stagedFiles, overlays } = raw;
  if (stagedFiles === undefined && overlays === undefined) {
    for (const { source } of [...spec.clips, ...(spec.music ? [spec.music] : [])])
      if ('file' in source && !fileId(source.file)) return;
    return spec;
  }
  if (
    spec.music ||
    !Array.isArray(stagedFiles) ||
    stagedFiles.length > spec.clips.length + 256 + 1 ||
    !stagedFiles.every(fileId) ||
    !Array.isArray(overlays) ||
    overlays.length > 256 ||
    !overlays.every(overlay)
  )
    return;
  const staged = new Set(stagedFiles);
  const referenced = snapshotFiles({ ...spec, overlays });
  for (const id of referenced) if (!staged.has(id)) return;
  // Do not let an unrelated upload in a damaged cleanup list be deleted on restart.
  return { ...spec, overlays, stagedFiles: [...referenced] };
}

function decode(value: unknown, name: string): Render | undefined {
  if (!object(value)) return;
  const { id, caller, status, createdAt, finishedAt, metadata, callback, error } = value;
  if (
    typeof id !== 'string' ||
    id + '.json' !== name ||
    typeof caller !== 'string' ||
    !caller.trim() ||
    !timestamp(createdAt)
  )
    return;
  if (
    callback !== undefined &&
    (typeof callback !== 'string' || !/^https?:$/.test(URL.parse(callback)?.protocol ?? ''))
  )
    return;
  const base = { id, caller, createdAt, metadata, callback };
  if (status === 'queued' || status === 'running') {
    if (finishedAt !== undefined || error !== undefined) return;
    const spec = recordedSpec(value.spec);
    if (spec) return { ...base, status, spec };
    return;
  }
  if (value.spec !== undefined || !timestamp(finishedAt)) return;
  if (status === 'succeeded' && error === undefined) return { ...base, status, finishedAt };
  if (
    status === 'failed' &&
    object(error) &&
    typeof error.code === 'string' &&
    typeof error.message === 'string'
  )
    return { ...base, status, finishedAt, error: { code: error.code, message: error.message } };
}

export async function loadRender(directory: string, name: string) {
  if (!/^render_[0-9a-f]{24}\.json$/.test(name)) return;
  try {
    const bytes = await fs.readFile(path.join(directory, name));
    return decode(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), name);
  } catch {
    // A single unreadable record must not disable other callers' engine API routes.
    return;
  }
}
