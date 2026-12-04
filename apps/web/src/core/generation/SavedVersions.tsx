import { getLocale, msg } from '../../i18n';
import type { ProjectState } from '../../types';
import { workspaceDiff } from './workflow';

interface Props {
  project: ProjectState;
  busy: boolean;
  restoring: string | null;
  onSelect: (id: string | null) => void;
  onRestore: (id: string) => void;
}

export default function SavedVersions({ project, busy, restoring, onSelect, onRestore }: Props) {
  return project.checkpoints
    ?.slice()
    .reverse()
    .map(checkpoint => {
      const diff = workspaceDiff(project, checkpoint.state);
      return (
        <article key={checkpoint.id} className="fo-version">
          <div>
            <h3>{checkpoint.name}</h3>
            <time>{new Date(checkpoint.createdAt).toLocaleString(getLocale())}</time>
          </div>
          <p>
            {msg(
              `当前比此版本新增 ${diff.added} 个素材，移除 ${diff.removed} 个，修改 ${diff.changed} 个${diff.sequenceChanged ? '，镜头编排有变化' : ''}。`,
              `Since this version: ${diff.added} added, ${diff.removed} removed, ${diff.changed} changed.${diff.sequenceChanged ? ' Shot order or timing has changed.' : ''}`,
            )}
          </p>
          <button
            type="button"
            className="fo-inline-button"
            disabled={busy}
            onClick={() => onSelect(checkpoint.id)}
          >
            {msg('回到这个版本', 'Restore this version')}
          </button>
          {restoring === checkpoint.id && (
            <div className="fo-work-confirm">
              <p>
                {msg(
                  '恢复画布和镜头编排前，会自动备份当前版本。生成计划将暂停。',
                  'The current version will be backed up before restoring the canvas and sequence. The shot plan will pause.',
                )}
              </p>
              <button type="button" disabled={busy} onClick={() => onRestore(checkpoint.id)}>
                {msg('确认恢复', 'Confirm restore')}
              </button>
              <button type="button" onClick={() => onSelect(null)}>
                {msg('返回', 'Back')}
              </button>
            </div>
          )}
        </article>
      );
    });
}
