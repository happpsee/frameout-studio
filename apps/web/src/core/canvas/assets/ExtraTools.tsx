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
        机位预演
      </button>
      <button type="button" onClick={() => setActive('eagle')}>
        Eagle 素材库
      </button>
      {upscaler && (
        <button type="button" onClick={() => setActive('upscale')}>
          批量 AI 超分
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
          字幕区域修补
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
