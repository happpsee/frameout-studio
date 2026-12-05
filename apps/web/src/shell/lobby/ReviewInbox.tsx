import { msg } from '../../i18n';
import { useEffect, useState } from 'react';
import type { ProjectState } from '../../types';
import ArchiveDialog from '../../core/project/ArchiveDialog';
import { projectReport } from './project-report';

function pendingReviews(project: ProjectState) {
  return (project.reviews ?? [])
    .filter(thread => !thread.resolved)
    .map(thread => {
      const i = project.sequence.findIndex(shot => shot.id === thread.shotId);
      const last = thread.messages.at(-1)!;
      return {
        id: thread.id,
        shot: thread.shotId,
        label: i < 0 ? '已移除的镜头' : '镜头 ' + (i + 1),
        last,
      };
    });
}

export default function ReviewInbox({
  close,
  open,
}: {
  close: () => void;
  open: (projectId: string, shotId: string) => void;
}) {
  const [report, setReport] =
    useState<Awaited<ReturnType<typeof projectReport<ReturnType<typeof pendingReviews>>>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void projectReport(pendingReviews).then(
      value => {
        if (live) setReport(value);
      },
      () => {
        if (live) setError('未能读取审片待办');
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const entries = report?.rows
    .flatMap(row => row.entries.map(thread => ({ ...thread, project: row.project })))
    .sort((a, b) => b.last.at - a.last.at);
  return (
    <ArchiveDialog title={msg('审片待办', 'Review inbox')} onClose={close} busy={false}>
      {error && <p role="alert">{error}</p>}
      {!report && !error && <p role="status">正在读取项目…</p>}
      {report?.errors.length ? (
        <p role="alert">读取失败的项目：{report.errors.join('、')}</p>
      ) : null}
      {entries?.length === 0 && <p>本机项目的审片意见都已处理。</p>}
      <ul className="fo-review-inbox">
        {entries?.map(thread => (
          <li key={thread.project.id + '/' + thread.id}>
            <button type="button" onClick={() => open(thread.project.id, thread.shot)}>
              <strong>
                {thread.project.title} · {thread.label}
              </strong>
              <span>
                {thread.last.author} {thread.last.text}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </ArchiveDialog>
  );
}
