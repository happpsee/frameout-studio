import LanguageSwitch from '../../ui/LanguageSwitch';
import { msg, useLocale } from '../../i18n';
import type { ProjectSummary } from '../../core/project/projects';
import ProjectSearch from './ProjectSearch';
import Icon from '../../ui/Icon';
import ThemeToggle from '../misc/ThemeToggle';
import RestoreProjectButton from './RestoreProjectButton';

interface LobbyHeaderProps {
  query: string;
  onQueryChange: (query: string) => void;
  results: ProjectSummary[];
  now: number;
  deletedCount: number;
  onOpenProject: (id: string) => void;
  onShowIntro: () => void;
  onShowTrash: () => void;
  section: LobbySection;
  onSection: (section: LobbySection) => void;
}

export type LobbySection = 'projects' | 'worlds' | 'teams';

export default function LobbyHeader({
  query,
  onQueryChange,
  results,
  now,
  deletedCount,
  onOpenProject,
  onShowIntro,
  onShowTrash,
  section,
  onSection,
}: LobbyHeaderProps) {
  const locale = useLocale();
  return (
    <header className="fo-lobby-header">
      <div className="fo-brand">
        <span className="fo-brand-mark" aria-hidden="true">
          F<span>↗</span>
        </span>
        <span className="fo-lobby-brand-word">
          FRAMEOUT
          {locale === 'zh-CN' && <span className="fo-brand-zh">{msg('帧外', 'FRAMEOUT')}</span>}
        </span>
      </div>
      <nav className="fo-lobby-sections" aria-label={msg('大厅分区', 'Sections')}>
        <button
          type="button"
          aria-current={section === 'projects' ? 'page' : undefined}
          onClick={() => onSection('projects')}
        >
          {msg('项目', 'Projects')}
        </button>
        <button
          type="button"
          aria-current={section === 'worlds' ? 'page' : undefined}
          onClick={() => onSection('worlds')}
        >
          {msg('世界观', 'Worlds')}
        </button>
        <button
          type="button"
          aria-current={section === 'teams' ? 'page' : undefined}
          onClick={() => onSection('teams')}
        >
          {msg('团队', 'Teams')}
        </button>
      </nav>
      <ProjectSearch
        query={query}
        onQueryChange={onQueryChange}
        results={results}
        now={now}
        onOpen={onOpenProject}
      />
      <nav className="fo-lobby-actions" aria-label={msg('大厅操作', 'Project actions')}>
        <RestoreProjectButton onOpenProject={onOpenProject} />
        <button type="button" className="fo-text-button fo-lobby-intro" onClick={onShowIntro}>
          {msg('产品介绍', 'Product tour')}
        </button>
        <button
          type="button"
          className="fo-lobby-icon-button fo-lobby-trash-button"
          aria-label={
            deletedCount
              ? msg(`已删除项目（${deletedCount} 个）`, `Deleted projects (${deletedCount})`)
              : msg('已删除项目', 'Deleted projects')
          }
          title={msg('已删除项目', 'Deleted projects')}
          onClick={onShowTrash}
        >
          <Icon name="trash" />
          {deletedCount > 0 && <span aria-hidden="true">{deletedCount}</span>}
        </button>
        <LanguageSwitch />
        <ThemeToggle />
      </nav>
    </header>
  );
}
