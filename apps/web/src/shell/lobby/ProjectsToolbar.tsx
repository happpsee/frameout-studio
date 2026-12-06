// The bar over the project list: its title (which switches personal and team projects for a user
// in a team), the status filters, and the review and usage reports.
import type { ReactNode } from 'react';
import { msg } from '../../i18n';
import type { ProjectStage } from './format';

export type Filter = 'all' | ProjectStage;
const projectFilters = (): { id: Filter; label: string }[] => [
  { id: 'all', label: msg('全部', 'All') },
  { id: 'film', label: msg('有成片', 'With a sequence') },
  { id: 'material', label: msg('只有素材', 'Assets only') },
  { id: 'blank', label: msg('空白', 'Empty') },
];

export default function ProjectsToolbar(props: {
  title: ReactNode;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  counts: Record<Filter, number>;
  empty: boolean;
  onReviews: () => void;
  onUsage: () => void;
}) {
  return (
    <div className="fo-lobby-toolbar">
      <h1>{props.title}</h1>
      <div
        className="fo-lobby-filters"
        role="group"
        aria-label={msg('按状态筛选', 'Filter by status')}
      >
        {projectFilters().map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={props.filter === id}
            onClick={() => props.onFilter(id)}
          >
            {label}
            <span>{props.counts[id]}</span>
          </button>
        ))}
      </div>
      <span className="fo-lobby-sort">
        {!props.empty
          ? msg('按最近更新排序', 'Recently updated first')
          : msg(
              '还没有项目：新建一个，或者打开示例试试',
              'Create your first project or explore an example.',
            )}
      </span>
      <button type="button" className="fo-text-button" onClick={props.onReviews}>
        {msg('审片待办', 'Review inbox')}
      </button>
      <button type="button" className="fo-text-button" onClick={props.onUsage}>
        {msg('生成用量', 'Generation usage')}
      </button>
    </div>
  );
}
