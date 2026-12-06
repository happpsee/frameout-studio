import LanguageSwitch from '../../ui/LanguageSwitch';
import { msg, useLocale } from '../../i18n';
import type { RefObject } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import Icon from '../../ui/Icon';
import ThemeToggle from '../misc/ThemeToggle';
import RestoreProjectButton from './RestoreProjectButton';
import { isApplePlatform } from './format';

interface LobbyHeaderProps {
  query: string;
  onQueryChange: (query: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  deletedCount: number;
  onOpenProject: (id: string) => void;
  onShowIntro: () => void;
  onShowTrash: () => void;
  section: LobbySection;
  onSection: (section: LobbySection) => void;
}

export type LobbySection = 'projects' | 'worlds' | 'teams';

/** ⌘K / Ctrl+K focuses the search field from anywhere in the lobby. */
function useSearchShortcut(searchRef: RefObject<HTMLInputElement | null>) {
  useHotkeys(
    'mod+k',
    () => {
      searchRef.current?.focus();
      searchRef.current?.select();
    },
    {
      preventDefault: true,
      // Also from inside the search field itself, but not over an open dialog.
      enableOnFormTags: true,
      ignoreEventWhen: () => Boolean(document.querySelector('dialog[open]')),
    },
  );
}

export default function LobbyHeader({
  query,
  onQueryChange,
  searchRef,
  deletedCount,
  onOpenProject,
  onShowIntro,
  onShowTrash,
  section,
  onSection,
}: LobbyHeaderProps) {
  const locale = useLocale();
  useSearchShortcut(searchRef);
  const shortcut = isApplePlatform() ? '⌘K' : 'Ctrl K';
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
      <div className="fo-lobby-search" role="search">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4.5 4.5" />
        </svg>
        <input
          ref={searchRef}
          type="search"
          value={query}
          placeholder={msg('搜索项目', 'Search projects')}
          aria-label={msg('搜索项目', 'Search projects')}
          aria-keyshortcuts="Meta+K Control+K"
          onChange={event => onQueryChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape' && query) {
              event.preventDefault();
              onQueryChange('');
            }
          }}
        />
        {!query && <kbd aria-hidden="true">{shortcut}</kbd>}
      </div>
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
