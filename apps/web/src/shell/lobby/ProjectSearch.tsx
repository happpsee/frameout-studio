import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { displayProjectTitle } from '../../core/project/project';
import type { ProjectSummary } from '../../core/project/projects';
import { msg } from '../../i18n';
import Icon from '../../ui/Icon';
import { isApplePlatform, projectStage, projectStatus, timeAgo } from './format';
import './ProjectSearch.css';

interface Props {
  query: string;
  results: ProjectSummary[];
  now: number;
  onQueryChange: (query: string) => void;
  onOpen: (id: string) => void;
}

// Show a short list immediately even for a library with thousands of projects.
const PAGE = 24;

export default function ProjectSearch({ query, results, now, onQueryChange, onOpen }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [limit, setLimit] = useState(PAGE);
  const index = selected
    ? Math.max(
        0,
        results.findIndex(project => project.id === selected),
      )
    : 0;
  const active = open ? results[index] : undefined;
  const activeId = active && listId + '-' + active.id;
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId, query]);

  function show() {
    setOpen(true);
    setSelected(undefined);
    setLimit(PAGE);
  }
  useHotkeys(
    'ctrl+k,meta+k',
    () => {
      input.current?.focus();
      input.current?.select();
      show();
    },
    {
      preventDefault: true,
      enableOnFormTags: true,
      ignoreEventWhen: () => Boolean(document.querySelector('dialog[open], [role="dialog"]')),
    },
  );

  function choose(id: string) {
    input.current?.blur();
    onOpen(id);
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    // Return accepts an IME candidate before it can ever open a project.
    if (
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey
    )
      return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      onQueryChange('');
    } else if (event.key === 'Enter' && active) {
      event.preventDefault();
      choose(active.id);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return show();
      const next = index + (event.key === 'ArrowDown' ? 1 : -1);
      if (results[next]) {
        setSelected(results[next].id);
        if (next >= limit) setLimit(limit + PAGE);
      }
    }
  }

  const label = msg('搜索项目', 'Search projects');
  return (
    <div className="fo-lobby-search" role="search">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="11" cy="11" r="6.5" />
        <path d="m16 16 4.5 4.5" />
      </svg>
      <input
        ref={input}
        type="search"
        role="combobox"
        autoComplete="off"
        value={query}
        placeholder={msg('搜索项目名或团队名', 'Search by project or team')}
        aria-label={label}
        aria-keyshortcuts="Meta+K Control+K"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={activeId}
        onFocus={show}
        onClick={() => !open && show()}
        onBlur={() => setOpen(false)}
        onChange={event => {
          show();
          onQueryChange(event.target.value);
        }}
        onKeyDown={navigate}
      />
      {!query && !open && <kbd aria-hidden="true">{isApplePlatform() ? '⌘K' : 'Ctrl K'}</kbd>}
      {open && (
        <div className="fo-project-results" onMouseDown={event => event.preventDefault()}>
          <ResultCount count={results.length} searching={Boolean(query.trim())} />
          <ul
            role="listbox"
            id={listId}
            aria-label={msg('快速打开项目', 'Quick open')}
            onScroll={event => {
              const list = event.currentTarget;
              if (
                limit < results.length &&
                list.scrollHeight - list.scrollTop - list.clientHeight < 100
              )
                setLimit(limit + PAGE);
            }}
          >
            {results.slice(0, Math.max(limit, index + 1)).map((project, i) => (
              <Result
                key={project.id}
                id={listId + '-' + project.id}
                project={project}
                size={results.length}
                index={i}
                active={project === active}
                now={now}
                choose={choose}
              />
            ))}
          </ul>
          {!!results.length && <KeyboardHints />}
        </div>
      )}
    </div>
  );
}

function ResultCount({ count, searching }: { count: number; searching: boolean }) {
  return (
    <div className="fo-project-result-count" role="status">
      {!count
        ? msg('没有匹配的项目', 'No matching projects')
        : searching
          ? msg('搜索结果', 'Search results')
          : msg('最近更新', 'Recently updated')}
      {!!count && (
        <span>{msg(`${count} 个项目`, `${count} ${count === 1 ? 'project' : 'projects'}`)}</span>
      )}
    </div>
  );
}

function KeyboardHints() {
  return (
    <div className="fo-project-result-keys" aria-hidden="true">
      <span>
        <kbd>↑</kbd> <kbd>↓</kbd> {msg('选择', 'Select')}
      </span>
      <span>
        <kbd>Enter</kbd> {msg('打开', 'Open')}
      </span>
      <span>
        <kbd>Esc</kbd> {msg('清除', 'Clear')}
      </span>
    </div>
  );
}

function Result({
  id,
  project,
  size,
  index,
  active,
  now,
  choose,
}: {
  id: string;
  project: ProjectSummary;
  size: number;
  index: number;
  active: boolean;
  now: number;
  choose: (id: string) => void;
}) {
  const stage = projectStage(project);
  const owner = project.team
    ? project.team.name || msg('未命名团队', 'Untitled team')
    : msg('个人', 'Personal');
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      aria-setsize={size}
      aria-posinset={index + 1}
      onClick={() => choose(project.id)}
    >
      <Icon name={stage === 'film' ? 'film' : stage === 'material' ? 'image' : 'folder'} />
      <div>
        <strong>{displayProjectTitle(project.title)}</strong>
        <small>
          {owner} · {projectStatus(project)}
        </small>
      </div>
      <span>{timeAgo(project.updatedAt, now)}</span>
    </li>
  );
}
