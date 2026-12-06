// The desktop end of “放进剪映草稿”: find 剪映's draft folder (asking when it is not where
// 剪映 keeps it), then write the draft the page made.
import path from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import { draftFolder, saveDraft } from './jianying.ts';
import { nativeText } from './language.ts';

export function jianyingSaver(userData: string, window: () => BrowserWindow | undefined) {
  const choose = async () => {
    const options = {
      title: nativeText('选择剪映草稿文件夹', 'Choose the Jianying drafts folder'),
      message: nativeText(
        '没找到剪映的草稿位置。在剪映「设置 → 草稿位置」里能看到它。',
        'Jianying drafts were not found. Jianying shows their place under Settings → Draft location.',
      ),
      properties: ['openDirectory' as const],
    };
    const owner = window();
    const picked = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    return picked.canceled ? '' : (picked.filePaths[0] ?? '');
  };
  return async (name: unknown, files: unknown) => {
    const folder = await draftFolder(path.join(userData, 'jianying-folder.txt'), choose);
    return folder ? saveDraft(folder, name, files) : '';
  };
}
