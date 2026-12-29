import { msg } from '../i18n';
import LanguageSwitch from '../ui/LanguageSwitch';
import { editorText as t } from './editor-text';
import { isDesktop } from '../platform';
import Icon from '../ui/Icon';
import ProjectTitle from './project/ProjectTitle';
import ThemeToggle from '../shell/misc/ThemeToggle';

interface StudioHeaderProps {
  title: string;
  /** Renames the project; without it the name is plain text. */
  onRename?: (title: string) => void;
  saveStatus: string;
  /** Whether the sequence has shots to preview or export. */
  hasShots: boolean;
  workflowOpen: boolean;
  /** The canvas, or the same project as a plain list of shots. */
  view?: StudioView;
  onView?: (view: StudioView) => void;
  /** Back to the project list. */
  onHome: () => void;
  onHelp: () => void;
  onToggleWorkflow: () => void;
  onSettings: () => void;
  onExportProject: () => void;
  onExportVideo: () => void;
  /** 精剪: the film in AI MediaKit's full editor. */
  onFineCut: () => void;
  onPreview: () => void;
}

export type StudioView = 'canvas' | 'list';

export default function StudioHeader({
  title,
  onRename,
  saveStatus,
  hasShots,
  workflowOpen,
  view = 'canvas',
  onView,
  onHome,
  onHelp,
  onToggleWorkflow,
  onSettings,
  onExportProject,
  onExportVideo,
  onFineCut,
  onPreview,
}: StudioHeaderProps) {
  // The desktop app keeps the tool actions in its side rail.
  const desktop = isDesktop();
  return (
    <header className="fo-header">
      <div className="fo-brand-slot">
        <button
          type="button"
          className="fo-back-projects"
          aria-label={t('返回项目列表')}
          title={t('返回项目列表')}
          onClick={onHome}
        >
          <Icon name="arrow-left" />
          <span>{t('项目')}</span>
        </button>
      </div>
      <div className="fo-project">
        <span className="fo-project-divider">/</span>
        <div>
          <ProjectTitle title={title} onRename={onRename} />
          <span className="fo-save">
            <i />
            <span className="fo-save-label">{saveStatus}</span>
          </span>
        </div>
      </div>
      {!desktop && (
        <nav className="fo-workspace-tabs" aria-label={t('工作区')}>
          {(['canvas', 'list'] as const).map(item => (
            <button
              key={item}
              type="button"
              className={view === item ? 'is-active' : undefined}
              aria-current={view === item ? 'page' : undefined}
              onClick={() => onView?.(item)}
            >
              {item === 'canvas' ? t('画布') : t('列表')}
            </button>
          ))}
          <button type="button" onClick={onHelp}>
            {t('使用指南')} <Icon name="arrow-up-right" />
          </button>
        </nav>
      )}
      <div className="fo-header-actions">
        <LanguageSwitch />
        <ThemeToggle />
        {!desktop && (
          <>
            <button
              type="button"
              className="fo-text-button fo-flow-button"
              aria-expanded={workflowOpen}
              onClick={onToggleWorkflow}
            >
              {t('镜头计划')}
            </button>
            <button
              type="button"
              className="fo-text-button fo-api-button"
              title={t('API 设置')}
              aria-label={t('API 设置')}
              onClick={onSettings}
            >
              <Icon name="settings" />
              <span>{t('API 设置')}</span>
            </button>
          </>
        )}
        <button
          type="button"
          className="fo-text-button fo-export-button"
          aria-label={msg('备份项目', 'Back up project')}
          aria-haspopup="dialog"
          title={msg('备份项目与素材', 'Back up project and media')}
          onClick={onExportProject}
        >
          <Icon name="download" />
          <span>{msg('备份项目', 'Back up project')}</span>
        </button>
        <button
          type="button"
          className="fo-text-button fo-export-video-button"
          title={t('导出成片')}
          aria-label={t('导出成片')}
          disabled={!hasShots}
          onClick={onExportVideo}
        >
          <Icon name="film" />
          <span>{t('导出成片')}</span>
        </button>
        <button
          type="button"
          className="fo-text-button fo-fine-cut-button"
          aria-label={msg('精剪', 'Fine cut')}
          title={msg(
            '在火山引擎剪辑器里精剪：花字、转场、滤镜、特效',
            'Cut the film in the Volcengine editor: titles, transitions, filters, effects',
          )}
          disabled={!hasShots}
          onClick={onFineCut}
        >
          <Icon name="scissors" />
          <span>{msg('精剪', 'Fine cut')}</span>
        </button>
        <button
          type="button"
          className="fo-primary-button"
          aria-label={t('预览成片')}
          title={t('预览成片')}
          disabled={!hasShots}
          onClick={onPreview}
        >
          <Icon name="play" />
          <span>{t('预览成片')}</span>
        </button>
      </div>
    </header>
  );
}
