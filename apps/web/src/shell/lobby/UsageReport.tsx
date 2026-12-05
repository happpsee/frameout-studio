import { msg } from '../../i18n';
import { useEffect, useState } from 'react';
import ArchiveDialog from '../../core/project/ArchiveDialog';
import { mergeUsage } from '../../core/generation/usage-history';
import { formatYuan } from '../../core/generation/pricing';
import { projectReport } from './project-report';

const readReport = () => projectReport(project => project.usage ?? [], true);

export default function UsageReport({ close }: { close: () => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof readReport>>>();
  const [error, setError] = useState('');
  const [project, setProject] = useState('');
  const [days, setDays] = useState(0);
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  useEffect(() => {
    let active = true;
    void readReport().then(
      result => {
        if (active) setData(result);
      },
      () => {
        if (active) setError('读取项目用量失败');
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const scope = (data?.rows ?? []).filter(row => !project || row.project.id === project);
  const entries = mergeUsage(scope.flatMap(row => row.entries)).filter(
    entry => !days || entry.at >= Date.now() - days * 86_400_000,
  );
  const providers = [...new Set(entries.map(entry => entry.provider))];
  const byProvider = entries.filter(entry => !provider || entry.provider === provider);
  const models = [...new Set(byProvider.map(entry => entry.model))];
  const filtered = byProvider
    .filter(entry => !model || entry.model === model)
    .sort((a, b) => b.at - a.at);
  const known = filtered.reduce((sum, entry) => sum + (entry.yuan ?? 0), 0);
  const unknown = filtered.filter(
    entry => entry.state === 'finished' && entry.yuan === null,
  ).length;
  return (
    <ArchiveDialog title={msg('生成用量', 'Generation usage')} onClose={close} busy={false}>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">正在读取本机项目…</p>}
      {data && (
        <div className="fo-usage-report">
          <div className="fo-usage-filters">
            <label>
              {msg('项目', 'Projects')}
              <select
                aria-label={msg('项目', 'Projects')}
                value={project}
                onChange={e => {
                  setProject(e.target.value);
                  setProvider('');
                  setModel('');
                }}
              >
                <option value="">{msg('全部项目', 'All projects')}</option>
                {data.rows.map(row => (
                  <option key={row.project.id} value={row.project.id}>
                    {row.project.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              时间
              <select
                aria-label="时间"
                value={days}
                onChange={e => {
                  setDays(Number(e.target.value));
                  setProvider('');
                  setModel('');
                }}
              >
                <option value={0}>全部时间</option>
                {[7, 30, 90].map(d => (
                  <option key={d} value={d}>
                    近 {d} 天
                  </option>
                ))}
              </select>
            </label>
            <label>
              {msg('供应商', 'Provider')}
              <select
                aria-label={msg('供应商', 'Provider')}
                value={provider}
                onChange={e => {
                  setProvider(e.target.value);
                  setModel('');
                }}
              >
                <option value="">全部供应商</option>
                {providers.map(p => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label>
              {msg('模型', 'Model')}
              <select
                aria-label={msg('模型', 'Model')}
                value={model}
                onChange={e => setModel(e.target.value)}
              >
                <option value="">全部模型</option>
                {models.map(m => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
          </div>
          <p>
            <strong>{formatYuan(known)}</strong> 已知报价估算 · {filtered.length} 条结果
            {unknown > 0 && ` · ${unknown} 条暂无报价`}
          </p>
          <p>
            汇总本机项目和回收站内的生成记录，费用以供应商账单为准。升级前已删除的素材仅保留原有总额。
          </p>
          {!!data.errors.length && <p role="alert">读取失败的项目：{data.errors.join('、')}</p>}
          <ol className="fo-usage-entries">
            {filtered.map(row => (
              <li key={row.id}>
                <span>
                  {row.at ? new Date(row.at).toLocaleDateString() : '日期未记录'} · {row.model}
                </span>
                <strong>
                  {row.state === 'failed'
                    ? msg('失败', 'Failed')
                    : row.yuan === null
                      ? '暂无报价'
                      : formatYuan(row.yuan)}
                </strong>
              </li>
            ))}
          </ol>
          {!filtered.length && <p>此范围内没有生成记录。</p>}
        </div>
      )}
    </ArchiveDialog>
  );
}
