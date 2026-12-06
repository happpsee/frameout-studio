// 精剪: the film in AI MediaKit's full editor (timeline, titles, transitions, filters, effects,
// subtitles, cloud export), over the whole studio. The editor's code is loaded only when this
// opens, so a studio that never uses it never downloads it. The project's clips, music, sounds and
// subtitles are uploaded the first time, numbered in film order; later openings send only what is
// new, and the editing project (with every edit in it) stays tied to this project.
import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import type { ProjectState, UpdateProject } from '../../types';
import Icon from '../../ui/Icon';
import { connected, loadConnection, type FineCutConnection } from './connection';
import { filmMaterials } from './film-materials';
import FineCutSettings from './FineCutSettings';
import './fine-cut.css';

const ENDPOINT = '/api/amk-proxy';
const KEY_HEADER = 'x-frameout-mediakit-key';

/** The editing project this project is cut in, made the first time. */
async function editingProject(
  project: ProjectState,
  update: UpdateProject,
  headers: Record<string, string>,
) {
  if (project.fineCut?.projectId) return project.fineCut.projectId;
  const response = await fetch(`${ENDPOINT}/api/v1/editing/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ name: project.title || msg('帧外成片', 'FRAMEOUT film') }),
  });
  const reply = (await response.json().catch(() => null)) as {
    data?: { project_id?: string };
    error?: { message?: string };
    message?: string;
  } | null;
  const id = reply?.data?.project_id;
  if (!response.ok || !id)
    throw new Error(
      reply?.error?.message ||
        reply?.message ||
        msg('没能创建剪辑工程，请检查 AI MediaKit 的 Key', 'Could not create the editing project.'),
    );
  update(draft => {
    draft.fineCut = { projectId: id };
  }, false);
  return id;
}

type Editor = { destroy(): void };

export default function FineCut(props: {
  project: ProjectState;
  update: UpdateProject;
  toast: (message: string) => void;
  onClose: () => void;
}) {
  const [connection, setConnection] = useState<FineCutConnection>(loadConnection);
  const [settings, setSettings] = useState(() => !connected(connection));
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const host = useRef<HTMLDivElement>(null);
  // The project as it was when 精剪 opened is what it starts from; callbacks are read when used.
  const project = useRef(props.project);
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    if (settings || !host.current) return;
    const container = host.current;
    let editor: Editor | null = null;
    let closed = false;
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
      const projectId = await editingProject(project.current, latest.current.update, headers);
      const { AmkEditor, createAmkDraftUploader } = await import('@volcengine/amk-editor');
      if (closed) return;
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
          onBack: () => latest.current.onClose(),
          onClose: () => latest.current.onClose(),
        },
      });
      editor = instance;
      await instance.whenReady();
      if (closed) return;
      const present = new Set(
        (await instance.fetchProjectMaterials()).map(item => item.source_material_id),
      );
      const todo = filmMaterials(project.current).filter(item => !present.has(item.id));
      if (todo.length) {
        const uploader = createAmkDraftUploader({ storage });
        try {
          const items = [];
          for (const [index, item] of todo.entries()) {
            if (closed) return;
            setStatus(
              msg(
                `正在上传 ${index + 1}/${todo.length}：${item.name}`,
                `Uploading ${index + 1}/${todo.length}: ${item.name}`,
              ),
            );
            const uploaded = await uploader.upload((await item.read()) as File);
            items.push({ ...uploaded, source_material_id: item.id, name: item.name });
          }
          await instance.importMaterials(items);
          latest.current.toast(
            msg(
              `已放进 ${todo.length} 个素材：按编号拖进时间线就是成片的顺序`,
              `${todo.length} items added; drag them in by number for the film's order`,
            ),
          );
        } finally {
          uploader.destroy();
        }
      }
      setStatus('');
    })().catch((caught: unknown) => {
      if (closed) return;
      setStatus('');
      setError(
        caught instanceof Error ? caught.message : msg('精剪打不开', 'Fine cut failed to open'),
      );
    });
    return () => {
      closed = true;
      editor?.destroy();
    };
  }, [settings, connection]);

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
