import { msg } from '../../i18n';
import { createProject } from './projects';

/** A browser can allow reads but still reject a new file or its list entry. */
export function createForOpen(...args: Parameters<typeof createProject>) {
  try {
    return createProject(...args).id;
  } catch {
    return null;
  }
}

export const creationFailure = () =>
  msg(
    '无法创建项目。请检查浏览器的存储权限和剩余空间后重试。',
    'Could not create the project. Check browser storage permissions and free space, then try again.',
  );
