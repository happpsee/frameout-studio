// 精剪: the film in AI MediaKit's full editor (timeline, titles, transitions, filters, effects,
// subtitles, cloud export), over the whole studio. The editor's code is loaded only when this
// opens, so a studio that never uses it never downloads it. The project's clips, music, sounds and
// subtitles are uploaded the first time, numbered in film order; later openings send only what is
// new, and the editing project (with every edit in it) stays tied to this project.
import { useLayoutEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { ProjectState, UpdateProject } from '../../types';
import Icon from '../../ui/Icon';
import { connected, loadConnection, type FineCutConnection } from './connection';
import { filmMaterials } from './film-materials';
import FineCutSettings from './FineCutSettings';
import './fine-cut.css';

const ENDPOINT = '/api/amk-proxy';
const KEY_HEADER = 'x-frameout-mediakit-key';

async function createProject(title: string, headers: Record<string, string>) {
  const response = await fetch(`${ENDPOINT}/api/v1/editing/projects`, {
    method: 'POST',
    redirect: 'error',
    // Allow the relay's 120 seconds, then release a stalled creation even if the editor has closed.
    signal: AbortSignal.timeout(150_000),
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ name: title || msg('帧外成片', 'FRAMEOUT film') }),
  });
  const reply = (await response.json().catch(() => null)) as {
    data?: { project_id?: string };
    error?: { message?: string };
    message?: string;
  } | null;
  const id = reply?.data?.project_id;
  if (!response.ok || typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id))
    throw new Error(
      reply?.error?.message ||
        reply?.message ||
        msg('没能创建剪辑工程，请检查 AI MediaKit 的 Key', 'Could not create the editing project.'),
    );
  return id;
}

// useWorkspace gives each mounted project one stable update function. A submitted POST
// can still succeed after closing the editor. Share it across reopenings, including
// StrictMode, and let only the most recently chosen MediaKit key bind its result.
type Creations = { pending: Map<string, Promise<string>>; current?: Promise<string> };
const creating = new WeakMap<UpdateProject, Creations>();

function editingProject(
  project: ProjectState,
  update: UpdateProject,
  headers: Record<string, string>,
) {
  if (project.fineCut?.projectId) return project.fineCut.projectId;
  const key = headers[KEY_HEADER];
  const state: Creations = creating.get(update) ?? { pending: new Map() };
  const previous = state.pending.get(key);
  if (previous) {
    state.current = previous;
    return previous;
  }
  const request = createProject(project.title, headers)
    .then(id => {
      if (state.current !== request) return id;
      let bound = id;
      update(draft => {
        if (draft.fineCut?.projectId) bound = draft.fineCut.projectId;
        else draft.fineCut = { projectId: id };
      }, false);
      return bound;
    })
    .finally(() => {
      state.pending.delete(key);
      if (!state.pending.size) creating.delete(update);
    });
  state.pending.set(key, request);
  state.current = request;
  creating.set(update, state);
  return request;
}

type Disposable = { destroy(): void };
type Props = {
  project: ProjectState;
  update: UpdateProject;
  toast: (message: string) => void;
  onClose: () => void;
};

function useEditor(props: Props, connection: FineCutConnection, settings: boolean) {
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  }, [props]);

  useLayoutEffect(() => {
    if (settings || !host.current) return;
    const { project, update } = latest.current;
    const container = host.current;
    const controller = new AbortController();
    const { signal } = controller;
    let editor: Disposable | undefined;
    let uploader: Disposable | undefined;
    let ready = false;
    const releaseUpload = () => {
      const active = uploader;
      uploader = undefined;
      active?.destroy();
    };
    const dispose = () => {
      if (signal.aborted) return;
      controller.abort();
      try {
        releaseUpload();
      } finally {
        editor?.destroy();
      }
    };
    const close = () => {
      if (!signal.aborted) latest.current.onClose();
    };
    const headers = { [KEY_HEADER]: connection.mediakitKey };
    const storage = {
      media_output_destination: connection.storage,
      // The user's own key pair on their own computer: no temporary credentials to mint.
      getUploadSTS: () => ({
        accessKeyId: connection.accessKey,
        accessKeySecret: connection.secretKey,
      }),
    };
    (async () => {
      setError('');
      setStatus(msg('正在打开剪辑器…', 'Opening the editor…'));
      const projectId = await editingProject(project, update, headers);
      signal.throwIfAborted();
      const { AmkEditor, createAmkDraftUploader } = await import('@volcengine/amk-editor');
      signal.throwIfAborted();
      const instance = new AmkEditor({
        container,
        projectId,
        endpoint: ENDPOINT,
        source: 'frameout',
        getHeaders: () => headers,
        theme: 'dark',
        storage,
        header: {
          show: true,
          onBack: close,
          onClose: close,
        },
      });
      editor = instance;
      await instance.whenReady();
      signal.throwIfAborted();
      ready = true;
      const materials = await instance.fetchProjectMaterials();
      signal.throwIfAborted();
      const present = new Set(materials.map(item => item.source_material_id));
      const todo = filmMaterials(project).filter(item => !present.has(item.id));
      if (todo.length) {
        const transfer = createAmkDraftUploader({ storage });
        uploader = transfer;
        try {
          const items = [];
          for (const [index, item] of todo.entries()) {
            setStatus(
              msg(
                `正在上传 ${index + 1}/${todo.length}：${item.name}`,
                `Uploading ${index + 1}/${todo.length}: ${item.name}`,
              ),
            );
            const file = await item.read(signal);
            signal.throwIfAborted();
            const uploaded = await transfer.upload(file as File, { signal });
            signal.throwIfAborted();
            items.push({ ...uploaded, source_material_id: item.id, name: item.name });
          }
          await instance.importMaterials(items, { signal });
          signal.throwIfAborted();
          latest.current.toast(
            msg(
              `已放进 ${todo.length} 个素材：按编号拖进时间线就是成片的顺序`,
              `${todo.length} items added; drag them in by number for the film's order`,
            ),
          );
        } finally {
          releaseUpload();
        }
      }
      setStatus('');
    })().catch((caught: unknown) => {
      if (signal.aborted) return;
      if (!ready) dispose();
      setStatus('');
      setError(
        caught instanceof Error ? caught.message : msg('精剪打不开', 'Fine cut failed to open'),
      );
    });
    return dispose;
  }, [settings, connection]);
  return { host, status, error };
}

export default function FineCut(props: Props) {
  const [connection, setConnection] = useState<FineCutConnection>(loadConnection);
  const [settings, setSettings] = useState(() => !connected(connection));
  const { host, status, error } = useEditor(props, connection, settings);
  return (
    <div className="fo-fine-cut" role="dialog" aria-label={msg('精剪', 'Fine cut')}>
      {settings ? (
        <FineCutSettings
          connection={connection}
          onSaved={saved => {
            setConnection(saved);
            setSettings(false);
          }}
          onCancel={() => (connected(connection) ? setSettings(false) : props.onClose())}
        />
      ) : (
        <>
          <div className="fo-fine-cut-bar">
            <strong>{msg('精剪', 'Fine cut')}</strong>
            {status && <span>{status}</span>}
            {error && (
              <span role="alert" className="fo-fine-cut-error">
                {error}
              </span>
            )}
            <button type="button" onClick={() => setSettings(true)}>
              {msg('连接设置', 'Connection')}
            </button>
            <button
              type="button"
              aria-label={msg('关闭精剪', 'Close fine cut')}
              onClick={props.onClose}
            >
              <Icon name="x" />
            </button>
          </div>
          <div ref={host} className="fo-fine-cut-editor" />
        </>
      )}
    </div>
  );
}
