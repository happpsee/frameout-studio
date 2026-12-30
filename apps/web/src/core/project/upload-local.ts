// Projects made in this browser before signing in, copied to the server in one go: each project,
// its saved versions and its media. They stay in this browser too. A project already on the
// server (by id) is skipped, so running it again only copies what is new.
import type { ProjectIndexEntry } from '@frameout/shared';
import { storageBridge } from '../../platform';
import { msg } from '../../i18n';
import { mergeIndex, parseProjectIndex } from './merge-index';
import { notifyProjectsChanged } from './projects';
import { browserMedia, encodeMedia } from './media-store';
import { readProject } from './read-project';
import {
  CHECKPOINTS_STORAGE_KEY,
  PROJECT_STORAGE_KEY,
  PROJECTS_INDEX_KEY,
  ProjectConflict,
  UnconfirmedIndexSave,
  indexFailure,
  readStoredValue,
  writeStoredValue,
} from './desktop-storage';

function parse(raw: string | ArrayBuffer | null) {
  try {
    return parseProjectIndex(
      raw === null || typeof raw === 'string'
        ? raw
        : new TextDecoder('utf-8', { fatal: true }).decode(raw),
    );
  } catch {
    throw new Error(
      msg(
        '项目列表无法读取，已停止上传。请检查浏览器和服务器上的项目列表。',
        'Upload stopped. Check the project lists in this browser and on the server.',
      ),
    );
  }
}
const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

// Copy the exact files the normal loader validated, including unknown fields. When versions
// are inline, the separate key may contain an obsolete snapshot and must not be copied.
function readSource(id: string, legacy: boolean, title: string) {
  const keys = {
    project: legacy ? PROJECT_STORAGE_KEY : `frameout-project-${id}`,
    checkpoints: legacy ? CHECKPOINTS_STORAGE_KEY : `frameout-checkpoints-${id}`,
  };
  const files = new Map<string, string>();
  try {
    const state = readProject(keys, key => {
      const raw = localStorage.getItem(key);
      if (raw !== null) files.set(key, raw);
      return raw;
    });
    return { state, project: files.get(keys.project)!, checkpoints: files.get(keys.checkpoints) };
  } catch (cause) {
    throw new Error(
      msg(
        `无法上传「${title}」，请检查浏览器里的项目文件和历史版本。`,
        `Could not upload “${title}”. Check the project and its saved versions in this browser.`,
      ),
      { cause },
    );
  }
}

// Check the whole project's references before its first write. Keep Blob handles here and
// encode just one file at a time. The batch only retains the type of each completed upload.
async function readMedia(
  state: ReturnType<typeof readProject>,
  entry: ProjectIndexEntry,
  uploaded: Map<string, string>,
  title: string,
) {
  const files = new Map<string, Blob>();
  async function include(id: unknown, kind: unknown) {
    if (id === undefined || id === '') return;
    if (typeof id !== 'string' || !/^media-[a-z0-9_-]{1,115}$/i.test(id))
      throw new Error('Invalid media ID');
    let type = uploaded.get(id) ?? files.get(id)?.type;
    if (!type) {
      const blob = await browserMedia(id);
      if (!blob?.size || !/^(image|video|audio)\/.+/.test(blob.type))
        throw new Error('Missing or damaged media');
      type = blob.type;
      files.set(id, blob);
    }
    if (kind !== undefined && (typeof kind !== 'string' || !type.startsWith(kind + '/')))
      throw new Error('Unexpected media type');
  }
  try {
    for (const workspace of [state, ...(state.checkpoints ?? []).map(item => item.state)]) {
      for (const card of workspace.cards) await include(card.mediaId, card.kind);
    }
    await include(entry.coverMediaId, entry.coverKind);
    return files;
  } catch (cause) {
    throw new Error(
      msg(
        `无法上传「${title}」，有素材缺失或无法读取。请检查浏览器里的原文件后重试。`,
        `Could not upload “${title}”. Check for missing or unreadable media in this browser and retry.`,
      ),
      { cause },
    );
  }
}

/** The projects in this browser's own storage (not deleted). */
const browserProjects = () =>
  parse(localStorage.getItem(PROJECTS_INDEX_KEY)).projects.filter(
    entry => entry.deletedAt === undefined,
  );

const displayTitle = (entry: ProjectIndexEntry) =>
  typeof entry.title === 'string' && entry.title.trim() ? entry.title : entry.id;

export function browserUploadChoices() {
  try {
    const server = new Set(parse(readStoredValue(PROJECTS_INDEX_KEY)).projects.map(p => p.id));
    return browserProjects()
      .filter(entry => !server.has(entry.id))
      .map(entry => ({ id: entry.id, title: displayTitle(entry) }));
  } catch {
    return null;
  }
}

export const browserProjectsToUpload = () => browserUploadChoices()?.length ?? null;

interface UploadOptions {
  selected?: ReadonlySet<string>;
  onSkipped?: (ids: string[]) => void;
  onUploaded?: (id: string) => void;
  signal?: AbortSignal;
}

/** Stop only between projects. A file and its list entry must finish together. */
export async function uploadBrowserProjects(
  progress?: (done: number, total: number) => void,
  { selected, signal, onSkipped, onUploaded }: UploadOptions = {},
) {
  const storage = storageBridge();
  if (!storage) throw new Error('No server storage');
  let base = readStoredValue(PROJECTS_INDEX_KEY);
  let server = parse(await storage.read(PROJECTS_INDEX_KEY));
  const checkSession = () => {
    if (storageBridge() !== storage || indexFailure())
      throw new Error(
        msg(
          '请检查登录状态和项目列表保存状态后重试。',
          'Check your sign-in and project list save status before retrying.',
        ),
      );
  };
  checkSession();
  const current = parse(readStoredValue(PROJECTS_INDEX_KEY));
  const have = new Set([...server.projects, ...current.projects].map(entry => entry.id));
  const todo = browserProjects().filter(
    entry => (!selected || selected.has(entry.id)) && !have.has(entry.id),
  );
  if (selected) {
    const ready = new Set(todo.map(entry => entry.id));
    onSkipped?.([...selected].filter(id => !ready.has(id)));
  }
  const uploaded = new Map<string, string>();
  for (const [done, { storage: where, ...entry }] of todo.entries()) {
    if (signal?.aborted) return done;
    checkSession();
    progress?.(done, todo.length);
    const title = displayTitle(entry);
    const source = readSource(entry.id, where === 'legacy', title);
    const media = await readMedia(source.state, entry, uploaded, title);
    // Keep backup readers and temporary media handling out of the initial settings bundle.
    const { copyTemporaryResults } = await import('./upload-temporary').catch(cause => {
      throw new Error(
        msg(
          '无法加载上传组件，请刷新页面后重试。',
          'Could not load the uploader. Reload the page and try again.',
        ),
        { cause },
      );
    });
    checkSession();
    await copyTemporaryResults(source, entry, media, !!selected?.has(entry.id), title);
    const { project, checkpoints } = source;
    checkSession();
    try {
      for (const [id, blob] of media) {
        const data = await encodeMedia(blob);
        if (storage.create) await storage.create(id, data);
        else await storage.write(id, data);
        uploaded.set(id, blob.type);
      }
      const key = `frameout-project-${entry.id}`;
      if (storage.create) {
        await storage.create(key, bytes(project), checkpoints ? bytes(checkpoints) : null);
      } else {
        await storage.write(key, bytes(project));
        if (checkpoints)
          await storage.write(`frameout-checkpoints-${entry.id}`, bytes(checkpoints));
      }
      checkSession();
      // Keep in-tab edits. Versioned hosts already reconcile remote changes in the writer.
      const local = readStoredValue(PROJECTS_INDEX_KEY);
      const index = storage.versionedIndex
        ? parse(local)
        : parse(mergeIndex(base, local ?? JSON.stringify(parse(null)), JSON.stringify(server)));
      if (index.projects.some(project => project.id === entry.id))
        throw new ProjectConflict(
          msg(
            '项目列表已变化，请重新选择。',
            'The project list changed. Select the projects again.',
          ),
        );
      index.projects.push(entry);
      base = JSON.stringify(index);
      await writeStoredValue(PROJECTS_INDEX_KEY, base);
      if (!storage.versionedIndex) server = index;
      notifyProjectsChanged();
      onUploaded?.(entry.id);
    } catch (cause) {
      if (cause instanceof ProjectConflict)
        throw new ProjectConflict(
          msg(`「${title}」${cause.message}`, `“${title}” ${cause.message}`),
          { cause },
        );
      if (cause instanceof UnconfirmedIndexSave)
        throw new UnconfirmedIndexSave(
          msg(`「${title}」${cause.message}`, `“${title}” ${cause.message}`),
          { cause },
        );
      throw new Error(
        msg(
          `「${title}」上传未完成，请检查服务器连接和存储后重试。`,
          `Upload of “${title}” did not finish. Check the server connection and storage, then retry.`,
        ),
        { cause },
      );
    }
  }
  progress?.(todo.length, todo.length);
  return todo.length;
}
