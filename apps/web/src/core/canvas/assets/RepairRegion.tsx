import { msg } from '../../../i18n';
import { useEffect, useState } from 'react';
import { MAX_MEDIA_BYTES, type SubtitleRegion } from '@frameout/shared';
import type { Card } from '../../../types';
import { desktopBridge } from '../../../platform';
import ArchiveDialog from '../../project/ArchiveDialog';
import { cardBlob } from './shelf';
import VideoMask from './VideoMask';

type Props = { card: Card; importFiles: (files: File[]) => Promise<string[]>; onClose: () => void };
const fail = (e: unknown) => (e instanceof Error ? e.message : '视频处理失败。');
export default function RepairRegion({ card, importFiles, onClose }: Props) {
  const service = desktopBridge()?.subtitleRepair;
  const [source, setSource] = useState<{ blob: Blob; url: string }>();
  const [mask, setMask] = useState<SubtitleRegion>();
  const [phase, setPhase] = useState<'loading' | 'ready' | 'preparing' | 'working' | 'saving'>(
    'loading',
  );
  const [error, setError] = useState('');
  const busy = ['preparing', 'working', 'saving'].includes(phase);
  useEffect(() => {
    let live = true;
    let url = '';
    async function load() {
      if (!service) throw new Error('请在桌面客户端打开此功能。');
      const reason = await service.check();
      if (reason) throw new Error(reason);
      const blob = await cardBlob(card);
      if (blob.size > MAX_MEDIA_BYTES) throw new Error('桌面版单个视频最大支持 100 MB。');
      if (!live) return;
      url = URL.createObjectURL(blob);
      setSource({ blob, url });
      setPhase('ready');
    }
    void load().catch(e => {
      if (live) setError(fail(e));
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [card, service]);
  async function render() {
    if (!source || !mask || !service || phase !== 'ready') return;
    setError('');
    setPhase('preparing');
    try {
      const input = await source.blob.arrayBuffer();
      setPhase('working');
      const bytes = await service.render(input, mask);
      setPhase('saving');
      const ids = await importFiles([
        new File([bytes], card.name + ' · 字幕区域修补.mp4', { type: 'video/mp4' }),
      ]);
      if (!ids.length) throw new Error('处理结果未导入。');
      onClose();
    } catch (e) {
      setError(fail(e));
      setPhase('ready');
    }
  }
  return (
    <ArchiveDialog
      title={msg('字幕区域修补', 'Repair burned-in subtitles')}
      busy={busy}
      onClose={onClose}
    >
      <div className="fo-repair">
        <p>
          拖框圈住烧录字幕。整段视频会用选区四周的像素填补，人物经过、复杂纹理或移动字幕可能留下模糊痕迹。
        </p>
        {source && (
          <VideoMask
            url={source.url}
            mask={mask}
            setMask={setMask}
            busy={busy}
            setError={setError}
          />
        )}
        {error && <p role="alert">{error}</p>}
        {!error && phase === 'loading' && <p role="status">正在检查本机 FFmpeg 并读取视频…</p>}
        {busy && (
          <p role="status">
            {phase === 'saving' ? '正在将成品放入画布…' : '正在修补视频并保留音轨…'}
          </p>
        )}
        <footer>
          {phase === 'working' && (
            <button
              type="button"
              onClick={() => void service?.cancel().catch(e => setError(fail(e)))}
            >
              取消处理
            </button>
          )}
          <button
            className="fo-library-upload"
            type="button"
            disabled={phase !== 'ready' || !mask}
            onClick={() => void render()}
          >
            保存修补后的视频
          </button>
        </footer>
      </div>
    </ArchiveDialog>
  );
}
