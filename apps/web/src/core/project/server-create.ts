import { RELATED_REVISION, relatedProjectFile, STORAGE_REVISION } from '@frameout/shared';
import { msg } from '../../i18n';
import { ProjectConflict } from './desktop-storage';

type Raw = { bytes: ArrayBuffer | null; revision: string | null };
type Send = (
  key: string,
  data: ArrayBuffer,
  headers: Record<string, string>,
  suffix?: string,
) => Promise<Response>;

const conflict = () =>
  new ProjectConflict(
    msg(
      '服务器上已有相同 ID 的其他项目或素材，上传已停止。',
      'Upload stopped. A project or file with the same ID has different content on the server.',
    ),
  );

function check(answer: Response) {
  if (answer.status === 409) throw conflict();
  if (answer.status !== 204) throw new Error('storage ' + answer.status);
  return answer.headers.get(STORAGE_REVISION);
}

export function sameBytes(left: ArrayBuffer, right: ArrayBuffer) {
  if (left.byteLength !== right.byteLength) return false;
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Import without accepting a revision into the editor or poisoning its save queue on conflict. */
export function serverCreate(supported: boolean, read: (key: string) => Promise<Raw>, send: Send) {
  return async (key: string, data: ArrayBuffer, versions?: ArrayBuffer | null) => {
    const peer = key.startsWith('frameout-project-') && relatedProjectFile(key);
    if (
      (!peer && (!/^media-[\w-]{1,115}$/.test(key) || versions)) ||
      !data.byteLength ||
      versions?.byteLength === 0
    )
      throw new Error(msg('上传的项目或素材格式无效', 'Invalid project or media upload'));
    if (supported) {
      const suffix = peer ? '/create?canvas=' + data.byteLength : '/create';
      const size = data.byteLength + (versions?.byteLength ?? 0);
      if (size > 110 * 1024 * 1024)
        throw new Error(msg('单次上传不能超过 110 MB', 'An upload cannot exceed 110 MB'));
      let body = data;
      if (versions) {
        const pair = new Uint8Array(size);
        pair.set(new Uint8Array(data));
        pair.set(new Uint8Array(versions), data.byteLength);
        body = pair.buffer;
      }
      check(await send(key, body, {}, suffix));
      return;
    }

    // Older hosts can only compare before PUT. A revision-aware host can still refuse
    // a race on either project file. Never downgrade after an error on the new endpoint.
    const current = await read(key);
    if (current.bytes && !sameBytes(current.bytes, data)) throw conflict();
    const request: Record<string, string> = { [STORAGE_REVISION]: 'missing' };
    if (peer) {
      const history = await read(peer);
      if (history.bytes && (!versions || !sameBytes(history.bytes, versions))) throw conflict();
      if (current.bytes && versions && !history.bytes) throw conflict();
      request[RELATED_REVISION] = history.bytes ? (history.revision ?? 'missing') : 'missing';
      if (!history.bytes && versions) {
        const revision = check(await send(peer, versions, request));
        request[RELATED_REVISION] = revision ?? 'missing';
      }
    }
    if (!current.bytes) check(await send(key, data, request));
  };
}
