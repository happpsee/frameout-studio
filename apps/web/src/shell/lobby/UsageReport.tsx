import { useEffect, useState } from 'react';
import { getLocale, msg } from '../../i18n';
import ArchiveDialog from '../../core/project/ArchiveDialog';
import { formatYuan } from '../../core/generation/pricing';
import { downloadFile } from '../../ui/download-file';
import Icon from '../../ui/Icon';
import { readUsageReport, usageProjects, usageRows, usageCsv } from './usage-report';

type Report = Awaited<ReturnType<typeof readUsageReport>>;

export default function UsageReport({ close }: { close: () => void }) {
  const [data, setData] = useState<Report>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void readUsageReport().then(
      result => {
        if (active) setData(result);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return (
    <ArchiveDialog title={msg('生成用量', 'Generation usage')} onClose={close} busy={false}>
      {error && <p role="alert">{msg('读取项目用量失败', 'Could not read project usage.')}</p>}
      {!data && !error && (
        <p role="status">{msg('正在读取本机项目…', 'Reading local projects…')}</p>
      )}
      {data && <UsageDetails data={data} />}
    </ArchiveDialog>
  );
}

function Filter({
  name,
  value,
  onChange,
  options,
}: {
  name: string;
  value: string;
  onChange: (value: string) => void;
  options: [string, string][];
}) {
  return (
    <label>
      {name}
      <select aria-label={name} value={value} onChange={e => onChange(e.target.value)}>
        {options.map(([id, title]) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
      </select>
    </label>
  );
}

function UsageDetails({ data }: { data: Report }) {
  const [project, setProject] = useState('');
  const [days, setDays] = useState('0');
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const projects = usageProjects(data.rows);
  const start = days === '0' ? 0 : Date.now() - Number(days) * 86_400_000;
  const entries = usageRows(projects, project).filter(entry => entry.at >= start);
  const providers = [...new Set(entries.map(entry => entry.provider))];
  const byProvider = entries.filter(entry => !provider || entry.provider === provider);
  const models = [...new Set(byProvider.map(entry => entry.model))];
  const filtered = byProvider.filter(entry => !model || entry.model === model);
  const incomplete = !project && data.errors.length > 0;
  function changeProvider(value: string) {
    setProvider(value);
    setModel('');
  }
  return (
    <div className="fo-usage-report">
      <div className="fo-usage-filters">
        <Filter
          name={msg('项目', 'Projects')}
          value={project}
          onChange={value => {
            setProject(value);
            changeProvider('');
          }}
          options={[
            ['', msg('全部项目', 'All projects')],
            ...projects.map(({ id, title }): [string, string] => [id, title]),
          ]}
        />
        <Filter
          name={msg('时间', 'Date range')}
          value={days}
          onChange={value => {
            setDays(value);
            changeProvider('');
          }}
          options={[
            ['0', msg('全部时间', 'All time')],
            ...[7, 30, 90].map((d): [string, string] => [
              String(d),
              msg(`近 ${d} 天`, `Last ${d} days`),
            ]),
          ]}
        />
        <Filter
          name={msg('供应商', 'Provider')}
          value={provider}
          onChange={changeProvider}
          options={[
            ['', msg('全部供应商', 'All providers')],
            ...providers.map((p): [string, string] => [p, p]),
          ]}
        />
        <Filter
          name={msg('模型', 'Model')}
          value={model}
          onChange={setModel}
          options={[
            ['', msg('全部模型', 'All models')],
            ...models.map((m): [string, string] => [m, m]),
          ]}
        />
      </div>
      {incomplete && (
        <p role="alert">
          {msg(
            `未能读取「${data.errors.join('」、「')}」，无法导出全部用量。可单独导出已读取的项目。`,
            `Could not read “${data.errors.join('”, “')}”. Export is available only for individual projects that loaded.`,
          )}
        </p>
      )}
      <UsageResults rows={filtered} incomplete={incomplete} />
    </div>
  );
}

function UsageResults({
  rows,
  incomplete,
}: {
  rows: ReturnType<typeof usageRows>;
  incomplete: boolean;
}) {
  const total = rows.reduce((sum, row) => sum + (row.yuan ?? 0), 0);
  const failed = rows.filter(row => row.state === 'failed').length;
  const unpriced = rows.filter(row => row.state === 'finished' && row.yuan === null).length;
  const date = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <>
      <div className="fo-usage-summary">
        <div>
          <p>
            <strong>{formatYuan(total)}</strong> {msg('估算费用', 'Estimated cost')}
          </p>
          <span>
            {msg(
              `${rows.length} 条结果`,
              `${rows.length} ${rows.length === 1 ? 'result' : 'results'}`,
            )}
            {failed > 0 && msg(` · ${failed} 条失败`, ` · ${failed} failed`)}
            {unpriced > 0 && msg(` · ${unpriced} 条暂无报价`, ` · ${unpriced} unpriced`)}
          </span>
        </div>
        <button
          className="fo-primary-button"
          type="button"
          disabled={incomplete || !rows.length}
          onClick={() => downloadFile(usageCsv(rows), 'frameout-usage.csv')}
        >
          <Icon name="download" />
          {msg('导出 CSV', 'Export CSV')}
        </button>
      </div>
      {rows.length ? (
        <ol className="fo-usage-entries">
          {rows.map(row => (
            <li key={row.id}>
              <div>
                <span>
                  {row.model} · {row.kind}
                </span>
                <span>{row.projects}</span>
                <span>
                  {row.provider} ·{' '}
                  {row.at ? date.format(row.at) : msg('日期未记录', 'Date not recorded')}
                </span>
              </div>
              <strong className={row.state === 'failed' ? 'is-failed' : undefined}>
                {row.yuan === null ? row.status : formatYuan(row.yuan)}
              </strong>
            </li>
          ))}
        </ol>
      ) : (
        <p>{msg('此范围内没有生成记录。', 'No generation records match these filters.')}</p>
      )}
      <p>
        {msg(
          '含本机项目和回收站。同一次生成只计一次，费用以供应商账单为准。升级前删除的素材只保留原有总额。',
          'Includes local projects and Trash. Copies count once. Check your provider’s bill for actual costs. Only totals remain for assets deleted before the upgrade.',
        )}
      </p>
    </>
  );
}
