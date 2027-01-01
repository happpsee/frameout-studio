import { msg } from '../../i18n';
import { editorText as t, shotCount } from '../editor-text';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { exportAudioSupported, exportSupported } from './export-support';
import {
  EXPORT_QUALITIES,
  EXPORT_RATIOS,
  type ExportQuality,
  type ExportRatio,
} from './export-preferences';
import {
  downloadFile,
  useFilmExport,
  type ExportPhase,
  type FilmExportInput,
} from './useFilmExport';
import ShareFilm from './ShareFilm';
import type { Card } from '../../types';
import ReviewPackage from './ReviewPackage';
import Icon from '../../ui/Icon';
import Select from '../../ui/Select';
import { timeLabel } from './time-label';
import './ExportDialog.css';

export { soundNote } from './useFilmExport';

const fileSize = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KiB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

function ExportFormatOptions({
  ratio,
  quality,
  choose,
  running,
}: {
  ratio: ExportRatio;
  quality: ExportQuality;
  choose: (change: { ratio?: ExportRatio; quality?: ExportQuality }) => void;
  running: boolean;
}) {
  return (
    <div className="fo-export-options">
      <label>
        {t('画幅')}
        <Select
          label={t('导出画幅')}
          value={ratio}
          onChange={value => choose({ ratio: value as ExportRatio })}
          options={EXPORT_RATIOS.map(value => ({ value, label: value }))}
          disabled={running}
        />
      </label>
      <label>
        {t('清晰度')}
        <Select
          label={t('导出清晰度')}
          value={quality}
          onChange={value => choose({ quality: value as ExportQuality })}
          options={EXPORT_QUALITIES.map(value => ({ value, label: value }))}
          disabled={running}
        />
      </label>
    </div>
  );
}

function ExportStatus({ phase }: { phase: ExportPhase }) {
  return (
    <>
      {phase.kind === 'running' && (
        <div
          className="fo-export-progress"
          role="progressbar"
          aria-label={t('导出进度')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(phase.progress * 100)}
          style={{ '--progress': `${phase.progress * 100}%` } as CSSProperties}
        >
          <i />
          <span>
            {t('正在导出')} {Math.round(phase.progress * 100)}%
          </span>
        </div>
      )}
      {phase.kind === 'done' && (
        <p className="fo-export-status" role="status" data-state="success">
          {t('已导出')} {phase.fileName} · {fileSize(phase.bytes)}
          {phase.sound && <span className="fo-export-sound-note">{phase.sound}</span>}
        </p>
      )}
      {phase.kind === 'error' && (
        <p className="fo-export-status" role="alert" data-state="error">
          {phase.message}
        </p>
      )}
      {phase.kind === 'idle' && phase.message && (
        <p className="fo-export-status" role="status">
          {phase.message}
        </p>
      )}
    </>
  );
}

export default function ExportDialog({
  shots,
  subtitles,
  sounds,
  title,
  skipped,
  cards = [],
  onClose,
}: FilmExportInput & {
  skipped: number;
  cards?: Card[];
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [uploading, setUploading] = useState(false);
  const { phase, ratio, quality, choose, start, cancel, hasVideo } = useFilmExport({
    shots,
    subtitles,
    sounds,
    title,
  });
  const total = shots.reduce((sum, shot) => sum + shot.duration, 0);
  const running = phase.kind === 'running';
  const supported = exportSupported();
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  function close() {
    cancel();
    onClose();
  }

  return (
    <dialog
      ref={dialog}
      className="fo-export-dialog"
      aria-labelledby="fo-export-heading"
      onCancel={event => {
        event.preventDefault();
        close();
      }}
      onClose={close}
    >
      <div className="fo-export-head">
        <div>
          <span className="fo-eyebrow">{t('最后一步')}</span>
          <h2 id="fo-export-heading">{t('导出成片')}</h2>
        </div>
        <button type="button" className="fo-icon-button" aria-label={t('关闭导出')} onClick={close}>
          <Icon name="x" />
        </button>
      </div>
      <p className="fo-export-summary">
        {shotCount(shots.length)} · {timeLabel(total)}
        {skipped > 0 && (
          <span>
            {msg(
              `另有 ${skipped} 个镜头素材缺失或未完成，已跳过`,
              `Skipped ${skipped} missing or unfinished ${skipped === 1 ? 'shot' : 'shots'}`,
            )}
          </span>
        )}
      </p>
      <ExportFormatOptions ratio={ratio} quality={quality} choose={choose} running={running} />
      <p className="fo-export-note">
        {msg(
          '按镜头顺序和时长渲染 MP4（H.264，30 帧/秒），根据时间线混音并绘制字幕。导出后可打包供逐镜审片。',
          'Render an H.264 MP4 at 30 fps with timeline audio and subtitles. Export a screening package to collect feedback by shot.',
        )}
      </p>
      <ExportStatus phase={phase} />
      {phase.kind === 'done' && shots.every(shot => shot.shotId) && (
        <ReviewPackage blob={phase.blob} shots={shots} title={title} />
      )}
      {phase.kind === 'done' && (
        <ShareFilm
          blob={phase.blob}
          shots={shots}
          cards={cards}
          title={title}
          onUploading={setUploading}
        />
      )}
      {supported && hasVideo && !exportAudioSupported() && (
        <p className="fo-export-status">{t('这个浏览器不能处理声音，导出的成片会没有声音。')}</p>
      )}
      {!supported && (
        <p className="fo-export-status" role="alert" data-state="error">
          {t('当前浏览器不支持视频编码，请使用最新版 Chrome、Edge 或桌面版。')}
        </p>
      )}
      {uploading && (
        <p className="fo-export-status" role="status" id="fo-share-pending">
          {msg(
            '上传结束后可重新导出。关闭此对话框不会取消上传，分享成功后可在「帧外账号 → 我的成片分享」查看链接。',
            'You can export again when the upload finishes. Closing this dialog won’t cancel it. Find the link under your account → My film links.',
          )}
        </p>
      )}
      <div className="fo-export-actions">
        {running ? (
          <button type="button" className="fo-text-button" onClick={cancel}>
            {t('取消导出')}
          </button>
        ) : phase.kind === 'done' ? (
          <button
            type="button"
            className="fo-text-button"
            onClick={() => downloadFile(phase.url, phase.fileName)}
          >
            <Icon name="download" />
            <span>{t('再次下载')}</span>
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          className="fo-primary-button"
          disabled={running || uploading || !supported || !shots.length}
          aria-describedby={uploading ? 'fo-share-pending' : undefined}
          onClick={() => void start()}
        >
          {phase.kind === 'done' ? t('重新导出') : t('开始导出')}
          <Icon name="arrow-up-right" />
        </button>
      </div>
    </dialog>
  );
}
