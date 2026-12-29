import { useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import {
  indexFailure,
  subscribeIndexFailure,
  writeStoredValue,
  readStoredValue,
  PROJECTS_INDEX_KEY,
} from './desktop-storage';

/** Visible both in the lobby and when the new project has already opened. */
export default function IndexFailure() {
  const failure = useSyncExternalStore(subscribeIndexFailure, indexFailure);
  if (!failure) return null;
  const retry = () => {
    const value = readStoredValue(PROJECTS_INDEX_KEY);
    if (value) void writeStoredValue(PROJECTS_INDEX_KEY, value)?.catch(() => {});
  };
  return (
    <div className="fo-save-conflict" role="alert">
      <span>
        {failure === 'conflict'
          ? msg(
              '项目列表已在别处修改，本次更改未同步。请先备份新建的项目，再刷新页面。',
              'The project list changed elsewhere. Back up new projects before refreshing.',
            )
          : msg(
              '项目列表保存失败。请重试，离开前先备份新建的项目。',
              'Could not save the project list. Retry or back up new projects before leaving.',
            )}
      </span>
      {failure === 'failed' && (
        <button type="button" onClick={retry}>
          {msg('重试', 'Retry')}
        </button>
      )}
    </div>
  );
}
