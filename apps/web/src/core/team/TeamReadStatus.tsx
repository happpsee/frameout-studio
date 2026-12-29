import { msg } from '../../i18n';
import { loadTeams } from './teams';
import './teams.css';

export default function TeamReadStatus({
  loading,
  retryDetail,
}: {
  loading: boolean;
  retryDetail?: () => void;
}) {
  if (loading)
    return (
      <span role="status" className="is-faint">
        {retryDetail
          ? msg('正在加载团队详情…', 'Loading team details…')
          : msg('正在加载团队列表…', 'Loading teams…')}
      </span>
    );
  return (
    <div className="fo-team-read">
      <div role="alert">
        <strong>
          {retryDetail
            ? msg('无法加载团队详情', 'Could not load team details')
            : msg('无法加载团队列表', 'Could not load your teams')}
        </strong>
        <span>
          {msg('请检查网络连接，或稍后重试。', 'Check your connection or try again later.')}
        </span>
      </div>
      <button type="button" className="fo-primary-button" onClick={retryDetail ?? loadTeams}>
        {msg('重试', 'Retry')}
      </button>
    </div>
  );
}
