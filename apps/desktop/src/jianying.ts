// Puts a 剪映 draft straight into 剪映's draft folder, so it shows up the next time 剪映 opens
// its drafts. The page builds the draft; its JSON names the folder as DRAFT_ROOT, filled in here
// with where the draft really lands.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JIANYING_DRAFT_ROOT, MAX_MEDIA_BYTES } from '@frameout/shared';

const FILE =
  /^(?:media\/\d{4}\.[a-z0-9]{1,5}|draft_content\.json|draft_info\.json|draft_meta_info\.json)$/;
const MAX_FILES = 400;

/** Where 剪映专业版 keeps drafts unless the user moved them. */
export function defaultDraftFolder(platform = process.platform, home = os.homedir()) {
  const tail = path.join('JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft');
  return platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), tail)
    : path.join(home, 'Movies', tail);
}

/** A folder name 剪映 shows as the draft's name: no path characters, and not one in use. */
async function freeName(folder: string, wanted: string) {
  const base =
    wanted
      // eslint-disable-next-line no-control-regex -- control characters cannot be in a folder name
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
      .trim()
      .slice(0, 60) || '帧外成片';
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} (${n})`;
    try {
      await fs.access(path.join(folder, name));
    } catch {
      return name;
    }
  }
}

/**
 * Writes the draft into `folder` (剪映's draft folder) and answers with the draft's name.
 * `name` and `files` arrive over IPC, so both are checked here.
 */
export async function saveDraft(folder: string, name: unknown, files: unknown) {
  if (
    typeof name !== 'string' ||
    !Array.isArray(files) ||
    !files.length ||
    files.length > MAX_FILES
  )
    throw new TypeError('Invalid draft');
  for (const file of files as { name?: unknown; data?: unknown }[])
    if (
      typeof file?.name !== 'string' ||
      !FILE.test(file.name) ||
      !(file.data instanceof ArrayBuffer) ||
      file.data.byteLength > MAX_MEDIA_BYTES
    )
      throw new TypeError('Invalid draft file');
  const draftName = await freeName(folder, name);
  const root = path.join(folder, draftName);
  // Only this draft's own folder is written; a file name cannot leave it.
  await fs.mkdir(path.join(root, 'media'), { recursive: true });
  for (const file of files as { name: string; data: ArrayBuffer }[]) {
    let data = Buffer.from(file.data);
    if (file.name.endsWith('.json'))
      data = Buffer.from(
        data.toString('utf8').split(JIANYING_DRAFT_ROOT).join(JSON.stringify(root).slice(1, -1)),
      );
    await fs.writeFile(path.join(root, file.name), data);
  }
  return draftName;
}

/**
 * 剪映's draft folder: the one chosen before, else the usual place; when neither is there, the
 * user is asked (`choose`), and the answer is kept in `remembered`. '' when the user gives up.
 */
export async function draftFolder(remembered: string, choose: () => Promise<string>) {
  let saved = '';
  try {
    saved = (await fs.readFile(remembered, 'utf8')).trim();
  } catch {
    /* Never chosen. */
  }
  for (const folder of [saved, defaultDraftFolder()])
    if (folder && (await fs.stat(folder).catch(() => null))?.isDirectory()) return folder;
  const chosen = await choose();
  if (chosen) await fs.writeFile(remembered, chosen);
  return chosen;
}
