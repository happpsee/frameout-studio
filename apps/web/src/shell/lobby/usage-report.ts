import { mergeUsage, type UsageEntry } from '../../core/generation/usage-history';
import { displayProjectTitle } from '../../core/project/project';
import { msg } from '../../i18n';
import { projectReport } from './project-report';

export const readUsageReport = () => projectReport(state => state.usage ?? [], true);

type ProjectRows = Awaited<ReturnType<typeof readUsageReport>>['rows'];

// Imported projects can contain links even in a name or model field.
function label(text: unknown) {
  if (typeof text !== 'string') return msg('未记录', 'Not recorded');
  const name = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim();
  if (/\/\/|\b(?:www\.|blob:|data:|file:|mailto:)/i.test(name))
    return msg('链接已省略', 'Link omitted');
  return !name || name === '未记录' ? msg('未记录', 'Not recorded') : name;
}

export function usageProjects(rows: ProjectRows) {
  const names = rows.map(({ project }) => {
    const title = label(displayProjectTitle(project.title));
    return project.deletedAt === undefined ? title : title + msg('（回收站）', ' (Trash)');
  });
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return rows.map(({ project, entries }, i) => {
    const name = names[i];
    if (counts.get(name) === 1) return { id: project.id, title: name, entries };
    // A real project can already have a name like “Draft (1)”.
    let index = seen.get(name) ?? 0;
    let title: string;
    do {
      index++;
      title = name + ' (' + index + ')';
    } while (counts.has(title));
    seen.set(name, index);
    return { id: project.id, title, entries };
  });
}

export function usageRows(projects: ReturnType<typeof usageProjects>, selected: string) {
  const sources = new Map<string, Set<string>>();
  const entries: UsageEntry[] = [];
  for (const project of projects) {
    if (selected && project.id !== selected) continue;
    for (const entry of project.entries) {
      const names = sources.get(entry.id) ?? new Set<string>();
      names.add(project.title);
      sources.set(entry.id, names);
      entries.push(entry);
    }
  }
  // Scope first, reconcile copies next, then filter by completion time and model.
  return mergeUsage(entries)
    .map(entry => {
      const failed = entry.state === 'failed';
      const date = new Date(entry.at);
      return {
        id: entry.id,
        at: entry.at > 0 && Number.isFinite(date.getTime()) ? entry.at : 0,
        projects: [...sources.get(entry.id)!].join(' / '),
        provider: label(entry.provider),
        model: label(entry.model),
        kind: entry.kind === 'image' ? msg('图片', 'Image') : msg('视频', 'Video'),
        state: entry.state,
        status: failed
          ? msg('失败', 'Failed')
          : entry.yuan === null
            ? msg('暂无报价', 'Unpriced')
            : msg('已估算', 'Estimated'),
        yuan: failed ? null : entry.yuan,
      };
    })
    .sort((a, b) => b.at - a.at);
}

function csvCell(value: string) {
  // Quoting commas is not enough: spreadsheet apps can still evaluate a quoted formula.
  const prefix = /^[=+@-]/.test(value.normalize('NFKC').trimStart()) ? "'" : '';
  return '"' + prefix + value.replaceAll('"', '""') + '"';
}

export function usageCsv(rows: ReturnType<typeof usageRows>) {
  const columns = [
    msg('时间 (UTC)', 'Time (UTC)'),
    msg('项目', 'Projects'),
    msg('类型', 'Type'),
    msg('供应商', 'Provider'),
    msg('模型', 'Model'),
    msg('状态', 'Status'),
    msg('估算费用 (CNY)', 'Estimated cost (CNY)'),
  ];
  const records = rows.map(row => [
    row.at ? new Date(row.at).toISOString() : '',
    row.projects,
    row.kind,
    row.provider,
    row.model,
    row.status,
    row.yuan?.toFixed(2) ?? '',
  ]);
  const csv = [columns, ...records].map(fields => fields.map(csvCell).join(',')).join('\r\n');
  return new Blob(['\uFEFF', csv, '\r\n'], { type: 'text/csv;charset=utf-8' });
}
