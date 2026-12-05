import { msg } from '../../i18n';
import { useRef, useState } from 'react';
import type { CanvasImportSummary } from '../../core/project/foreign-canvas';
import ArchiveDialog from '../../core/project/ArchiveDialog';
import { importProjectBackup, PROJECT_BACKUP_ACCEPT } from '../../core/project/project-backup';
import Icon from '../../ui/Icon';

type RestoreState =
  | { kind: 'loading'; name: string }
  | { kind: 'error'; message: string }
  | { kind: 'missing'; projectId: string; count: number; summary?: CanvasImportSummary };

export default function RestoreProjectButton({
  onOpenProject,
}: {
  onOpenProject: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<RestoreState | null>(null);
  const pick = () => input.current?.click();
  async function restore(file: File) {
    setState({ kind: 'loading', name: file.name });
    try {
      const result = await importProjectBackup(file);
      if (result.missingMedia || result.canvasImport) {
        setState({
          kind: 'missing',
          projectId: result.project.id,
          count: result.missingMedia,
          summary: result.canvasImport,
        });
      } else {
        setState(null);
        onOpenProject(result.project.id);
      }
    } catch (cause) {
      setState({
        kind: 'error',
        message: cause instanceof Error ? cause.message : '读取失败，请重新选择备份文件。',
      });
    }
  }
  return (
    <>
      <button
        type="button"
        className="fo-text-button fo-lobby-restore"
        onClick={pick}
        aria-label={msg('恢复项目', 'Restore project')}
        title="恢复 FRAMEOUT 备份，或导入 Tapnow Studio 及 BeefTV 中转画布 JSON"
      >
        <Icon name="upload" />
        <span>{msg('恢复项目', 'Restore project')}</span>
      </button>
      <input
        ref={input}
        hidden
        type="file"
        aria-label="选择项目备份"
        accept={PROJECT_BACKUP_ACCEPT}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void restore(file);
        }}
      />
      {state && (
        <ArchiveDialog
          title={msg('恢复项目', 'Restore project')}
          busy={state.kind === 'loading'}
          onClose={() => setState(null)}
        >
          {state.kind === 'loading' && <p role="status">正在从「{state.name}」恢复到新项目…</p>}
          {state.kind === 'error' && (
            <>
              <p role="alert">{state.message}</p>
              <footer>
                <button type="button" className="fo-primary-button" onClick={pick}>
                  重新选择文件
                </button>
              </footer>
            </>
          )}
          {state.kind === 'missing' && (
            <>
              {state.summary && <CanvasSummary summary={state.summary} />}
              {state.count > 0 && (
                <p role="status">已保留 {state.count} 个缺少原文件的素材位置，需要重新导入素材。</p>
              )}
              <footer>
                <button
                  type="button"
                  className="fo-primary-button"
                  onClick={() => {
                    onOpenProject(state.projectId);
                    setState(null);
                  }}
                >
                  打开恢复的项目
                </button>
              </footer>
            </>
          )}
        </ArchiveDialog>
      )}
    </>
  );
}

function CanvasSummary({ summary: s }: { summary: CanvasImportSummary }) {
  return (
    <section aria-label="画布导入结果">
      <p role="status">
        已从 {s.format} 建立新项目，包含 {s.cards} 张素材卡、{s.notes} 张文字卡和 {s.links} 条连线。
      </p>
      {s.remote > 0 && <p>{s.remote} 个素材使用外部链接，打开预览需要网络。</p>}
      {s.skippedNodes.length > 0 && (
        <p>
          未导入 {s.skippedNodes.length} 个节点（{s.skippedNodes.slice(0, 8).join('、')}
          {s.skippedNodes.length > 8 ? '…' : ''}）。
        </p>
      )}
      {s.skippedLinks > 0 && <p>{s.skippedLinks} 条连线的端点或连接方式无法还原。</p>}
      {s.shortenedNotes > 0 && <p>{s.shortenedNotes} 段文字超出文字卡长度，已截短。</p>}
    </section>
  );
}
