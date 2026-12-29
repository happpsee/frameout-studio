// Canvas projects through the engine API, for a person's own token (fo_pat_…): list, create,
// read and edit the projects they keep on this server, and put media on their canvas. Edits use
// the studio's own rules (the same operations as the agent tools), bundled from the web app.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type Request, type Response, type Router } from 'express';
import { renderProject, type Timeline } from './render/project.ts';
import type { Renders } from './render/renders.ts';
import { shownRender } from './render/routes.ts';
import { RelayError } from './relay.ts';
import { hasStoredFile, readStored, storedFile, writeStored } from './storage.ts';

type Project = { title: string } & Record<string, unknown>;
/** What the server takes from the web app's project code (src/headless/project-ops.ts). */
export interface ProjectOps {
  initialState(): Project;
  filmPlan(project: Project): Timeline;
  restoreProject(input: unknown): Project;
  serializeProject(project: Project): Project;
  summarizeProject(project: Project): { title: string } & Record<string, unknown>;
  describeProject(project: Project): Record<string, unknown>;
  projectVersion(project: Project): string;
  applyOperations(project: Project, operations: unknown): { draft: Project; results: unknown[] };
  addMediaCard(project: Project, media: { mediaId: string; mime: string; name: string }): string;
  useLocaleWithoutPage(locale: 'zh-CN' | 'en'): void;
}

/**
 * The bundle beside the server (dist/project-ops.mjs, copied into the image), or the web app's
 * source where TypeScript runs directly (tests). FRAMEOUT_PROJECT_OPS names another file.
 */
export async function loadProjectOps(): Promise<ProjectOps> {
  const here = import.meta.dirname;
  const files = [
    process.env.FRAMEOUT_PROJECT_OPS,
    path.join(here, 'project-ops.mjs'),
    path.join(here, '../dist/project-ops.mjs'),
  ].filter(Boolean) as string[];
  let ops: ProjectOps | undefined;
  for (const file of files)
    if (await hasStoredFile(file)) {
      ops = (await import(pathToFileURL(file).href)) as ProjectOps;
      break;
    }
  // A path in a variable, so the server bundle does not take the web app in.
  const source = '../../web/src/headless/project-ops.ts';
  ops ??= (await import(source)) as ProjectOps;
  ops.useLocaleWithoutPage('zh-CN');
  return ops;
}

const INDEX_KEY = 'frameout-projects-v1';
const ID = /^[a-z0-9]{1,40}$/;
const MEDIA_ID = /^media-[0-9a-f]{32}$/;
const MEDIA_LIMIT = '100mb';
type Entry = { id: string; title: string; updatedAt: number; deletedAt?: number } & Record<
  string,
  unknown
>;
type Index = { version: 1; projects: Entry[] } & Record<string, unknown>;

const notFound = () => new RelayError(404, 'NOT_FOUND', '找不到这个项目');
const invalid = (message: string) => new RelayError(400, 'INVALID_REQUEST', message);

const damaged = () =>
  new RelayError(500, 'PROJECT_DATA_INVALID', '项目数据格式异常，请检查存储或备份');

/** The studio can start with an empty canvas after an invalid restore. The API cannot
 * safely write changes on top of that fallback. Keep unknown or damaged files intact. */
async function readDocument(file: string): Promise<Record<string, unknown> | undefined> {
  const data = await readStored(file);
  if (data === null) return;
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw damaged();
  }
  if (value?.version !== 1) throw damaged();
  return value;
}

/** A person's projects in server storage, read and written one change at a time. */
function projectFiles(root: string, ops: Promise<ProjectOps>) {
  // One change at a time per person, so two requests never write over each other's index.
  const queues = new Map<number, Promise<unknown>>();
  const inTurn = <T>(user: number, work: () => Promise<T>) => {
    const next = (queues.get(user) ?? Promise.resolve()).then(work, work);
    queues.set(
      user,
      next.catch(() => {}),
    );
    return next;
  };
  const read = (user: number, key: string) => readDocument(storedFile(root, user, key));
  const write = (user: number, key: string, value: unknown) =>
    writeStored(storedFile(root, user, key), JSON.stringify(value));
  const readIndex = async (user: number): Promise<Index> => {
    const index = await read(user, INDEX_KEY);
    if (!index) return { version: 1, projects: [] };
    if (!Array.isArray(index.projects)) throw damaged();
    const ids = new Set<string>();
    for (const entry of index.projects) {
      if (typeof entry?.id !== 'string' || !ID.test(entry.id) || ids.has(entry.id)) throw damaged();
      ids.add(entry.id);
    }
    return index as Index;
  };
  /** The person's project, restored with the studio's rules. */
  const open = async (user: number, id: string) => {
    const index = await readIndex(user);
    const entry = index.projects.find(item => item.id === id && !item.deletedAt);
    const raw = ID.test(id) && entry ? await read(user, `frameout-project-${id}`) : null;
    if (!entry || !raw) throw notFound();
    if (!Array.isArray(raw.cards) || !Array.isArray(raw.sequence)) throw damaged();
    const project = (await ops).restoreProject(raw);
    // The page marks media as missing until it has loaded it; here, a file on the server is there.
    const cards = project.cards as { mediaId?: string; missingMedia?: boolean }[];
    for (const card of cards)
      if (
        card.missingMedia &&
        MEDIA_ID.test(card.mediaId ?? '') &&
        (await hasStoredFile(storedFile(root, user, card.mediaId!)))
      )
        delete card.missingMedia;
    return { index, entry, project };
  };
  /** Stores the changed project and what the project list shows of it. */
  const save = async (user: number, opened: Awaited<ReturnType<typeof open>>, project: Project) => {
    const { serializeProject, summarizeProject } = await ops;
    await write(user, `frameout-project-${opened.entry.id}`, serializeProject(project));
    Object.assign(opened.entry, summarizeProject(project), { updatedAt: Date.now() });
    await write(user, INDEX_KEY, opened.index);
  };

  return { inTurn, readIndex, open, save, write };
}

export function projectRoutes(
  router: Router,
  root: string,
  ops: Promise<ProjectOps>,
  handle: (route: (req: Request, res: Response) => unknown) => express.RequestHandler,
  renders: Renders,
  callbackOf: (value: unknown) => string | undefined,
) {
  const { inTurn, readIndex, open, save, write } = projectFiles(root, ops);
  const personOf = (res: Response) => {
    const user = res.locals.user as number | undefined;
    if (user === undefined)
      throw new RelayError(403, 'NEEDS_PERSONAL_TOKEN', '项目接口要用个人令牌（在帧外账号里创建）');
    return user;
  };

  router.get(
    '/projects',
    handle(async (_req, res) => {
      const { projects } = await readIndex(personOf(res));
      res.json({
        projects: projects
          .filter(item => !item.deletedAt)
          .map(({ id, title, updatedAt, cardCount, shotCount, durationSeconds }) => ({
            id,
            title,
            updatedAt,
            cardCount,
            shotCount,
            durationSeconds,
          })),
      });
    }),
  );
  router.post(
    '/projects',
    handle(async (req, res) => {
      const user = personOf(res);
      const { title } = (req.body ?? {}) as { title?: unknown };
      if (title !== undefined && typeof title !== 'string') throw invalid('title 需为文字');
      const { initialState, serializeProject, summarizeProject, projectVersion } = await ops;
      const project = { ...initialState() };
      if (title?.trim()) project.title = title.trim().slice(0, 80);
      const id = randomBytes(8).toString('hex');
      await inTurn(user, async () => {
        const index = await readIndex(user);
        await write(user, `frameout-project-${id}`, serializeProject(project));
        const now = Date.now();
        index.projects.push({ ...summarizeProject(project), id, createdAt: now, updatedAt: now });
        await write(user, INDEX_KEY, index);
      });
      res.status(201).json({ id, title: project.title, version: projectVersion(project) });
    }),
  );
  router.get(
    '/projects/:id',
    handle(async (req, res) => {
      const { project } = await open(personOf(res), String(req.params.id));
      const { projectVersion, describeProject } = await ops;
      res.json({
        id: req.params.id,
        version: projectVersion(project),
        ...describeProject(project),
      });
    }),
  );
  router.post(
    '/projects/:id/render',
    handle(async (req, res) => {
      const user = personOf(res);
      const { project } = await open(user, String(req.params.id));
      const { filmPlan, projectVersion } = await ops;
      const body: unknown = req.body ?? {};
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw invalid('渲染选项格式不正确');
      const options = body as Record<string, unknown>;
      if (options.version !== undefined && options.version !== projectVersion(project))
        throw new RelayError(409, 'VERSION_CONFLICT', '项目已修改，请重新读取再渲染');
      const render = await renderProject({
        root,
        user,
        renders,
        caller: res.locals.caller as string,
        options,
        callback: callbackOf(options.callback),
        project,
        filmPlan,
      });
      res.status(202).json(shownRender(render));
    }),
  );
  // The agent tools' edits. `version` is what was read: refused if the project changed since.
  router.patch(
    '/projects/:id',
    handle(async (req, res) => {
      const user = personOf(res);
      const { version, operations } = (req.body ?? {}) as Record<string, unknown>;
      const { applyOperations, projectVersion } = await ops;
      const reply = await inTurn(user, async () => {
        const opened = await open(user, String(req.params.id));
        const current = projectVersion(opened.project);
        if (version !== current)
          throw new RelayError(
            409,
            'VERSION_CONFLICT',
            `项目在你读取之后改过了（现在的版本是 ${current}），请重新读取再改`,
          );
        const { draft, results } = applyOperations(opened.project, operations);
        await save(user, opened, draft);
        return { version: projectVersion(draft), results };
      });
      res.json(reply);
    }),
  );
  // A picture, video or sound put on the canvas as a new card.
  router.post(
    '/projects/:id/media',
    express.raw({ type: () => true, limit: MEDIA_LIMIT }),
    handle(async (req, res) => {
      const user = personOf(res);
      const mime = String(req.headers['content-type'] ?? '')
        .split(';')[0]!
        .trim();
      if (!/^(image|video|audio)\/[\w.+-]+$/.test(mime))
        throw invalid('只能放图片、视频或音频（看 Content-Type）');
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!bytes.length) throw invalid('文件是空的');
      const name =
        typeof req.query.name === 'string' && req.query.name.trim()
          ? req.query.name.trim().slice(0, 120)
          : '素材';
      const { addMediaCard, projectVersion } = await ops;
      const reply = await inTurn(user, async () => {
        const opened = await open(user, String(req.params.id));
        const mediaId = `media-${randomBytes(16).toString('hex')}`;
        // The page's media format: the type's length, the type, then the file.
        const type = Buffer.from(mime);
        await writeStored(
          storedFile(root, user, mediaId),
          Buffer.concat([Buffer.of(type.length), type, bytes]),
        );
        const cardId = addMediaCard(opened.project, { mediaId, mime, name });
        await save(user, opened, opened.project);
        return { cardId, version: projectVersion(opened.project) };
      });
      res.status(201).json(reply);
    }),
  );
}
