import type { ReactNode } from 'react';
import { msg } from '../../i18n';
import { type EditorMessage, editorText as t } from '../editor-text';
import { useHotkeys } from 'react-hotkeys-hook';
import type { Card } from '../../types';
import type { MultiSelection } from './useMultiSelection';
import { visualOrder } from './canvas-selection';
import type { ArrangeMode } from './canvas-layout';
import { pending } from './CanvasCard';
import Icon from '../../ui/Icon';
import { busyElsewhere } from './useStudioShortcuts';
import './MultiSelectionBar.css';

interface MultiSelectionBarProps {
  selection: MultiSelection;
  children?: ReactNode;
  cards: Card[];
  /** The studio is on screen; keys are ignored otherwise. */
  enabled: boolean;
  /** A generation or a shot plan is running, so cards cannot be removed. */
  busy: boolean;
  toast: (message: string) => void;
  onAddShots: (ids: string[]) => void;
  onArrange: (ids: string[], mode: ArrangeMode) => void;
}

const ARRANGE: { mode: ArrangeMode; label: EditorMessage; icon: string }[] = [
  { mode: 'grid', label: '宫格排列', icon: 'grid' },
  { mode: 'row', label: '横向排列', icon: 'arrow-right' },
  { mode: 'column', label: '纵向排列', icon: 'arrow-down' },
];

/** Actions for two or more selected cards: add them to the cut, delete them, or deselect. */
export default function MultiSelectionBar({
  selection,
  children,
  cards,
  enabled,
  busy,
  toast,
  onAddShots,
  onArrange,
}: MultiSelectionBarProps) {
  const count = selection.ids.length;
  const chosen = cards.filter(card => selection.ids.includes(card.id));
  const ready = visualOrder(chosen).filter(card => !card.missingMedia && !pending(card));
  const remove = () => {
    if (busy) toast(t('先停止本页等待，再删除素材'));
    else selection.remove();
  };
  useHotkeys(['delete', 'backspace'], remove, {
    enabled: enabled && count >= 2,
    preventDefault: true,
    ignoreEventWhen: busyElsewhere,
  });

  if (count < 2) return null;
  return (
    <div
      className="fo-selection-actions fo-multi-selection"
      role="toolbar"
      aria-label={t('多选操作')}
    >
      <span className="fo-selected-name">{msg(`已选 ${count} 个`, `${count} selected`)}</span>
      <button
        type="button"
        className="fo-small-button fo-add-shot"
        disabled={!ready.length}
        title={ready.length ? undefined : t('选中的素材还没有完成')}
        onClick={() => onAddShots(ready.map(card => card.id))}
      >
        <Icon name="plus" />
        <span>{t('加入成片')}</span>
      </button>
      {children}
      {ARRANGE.map(({ mode, label, icon }) => (
        <button
          key={mode}
          type="button"
          className="fo-icon-button"
          aria-label={t(label)}
          title={t(label)}
          onClick={() => onArrange(selection.ids, mode)}
        >
          <Icon name={icon} />
        </button>
      ))}
      <button type="button" className="fo-small-button" disabled={busy} onClick={remove}>
        <Icon name="trash" />
        <span>{t('删除')}</span>
      </button>
      <button type="button" className="fo-small-button" onClick={selection.clear}>
        <Icon name="x" />
        <span>{t('取消选择')}</span>
      </button>
    </div>
  );
}

/** The box drawn while shift-dragging over empty canvas. */
