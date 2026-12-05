import { msg } from '../../../i18n';
import { useState } from 'react';
import type { Card } from '../../../types';
import { desktopBridge } from '../../../platform';
import { usable } from './shelf';
import UpscaleDialog from './UpscaleDialog';
import RepairRegion from './RepairRegion';
import EaglePicker from './EaglePicker';
import PrevisDialog from './PrevisDialog';

export default function ExtraTools({
  importFiles,
  selected,
  cards,
}: {
  cards: Card[];
  selected?: Card;
  importFiles: (files: File[]) => Promise<string[]>;
}) {
  const [active, setActive] = useState<'eagle' | 'previs' | 'upscale' | null>(null);
  const [repair, setRepair] = useState<Card>();
  const upscaler = desktopBridge()?.comfyUpscale;
  return (
    <div className="fo-asset-tools">
      <button type="button" onClick={() => setActive('previs')}>
        {msg('机位预演', 'Camera previs')}
      </button>
      <button type="button" onClick={() => setActive('eagle')}>
        {msg('Eagle 素材库', 'Eagle library')}
      </button>
      {upscaler && (
        <button type="button" onClick={() => setActive('upscale')}>
          {msg('批量 AI 超分', 'Batch AI upscaling')}
        </button>
      )}
      {active === 'upscale' && upscaler && (
        <UpscaleDialog
          cards={cards}
          selected={selected}
          service={upscaler}
          importFiles={importFiles}
          onClose={() => setActive(null)}
        />
      )}
      {desktopBridge()?.subtitleRepair && (
        <button
          type="button"
          disabled={!selected || selected.kind !== 'video' || !usable(selected)}
          onClick={() => setRepair(selected)}
        >
          {msg('字幕区域修补', 'Repair burned-in subtitles')}
        </button>
      )}
      {repair && (
        <RepairRegion
          card={repair}
          importFiles={importFiles}
          onClose={() => setRepair(undefined)}
        />
      )}
      {active === 'eagle' && (
        <EaglePicker importFiles={importFiles} onClose={() => setActive(null)} />
      )}
      {active === 'previs' && (
        <PrevisDialog importFiles={importFiles} onClose={() => setActive(null)} />
      )}
    </div>
  );
}
