import { boardLine } from '../storyboard/input-versions';
import { msg } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { ProjectState, UpdateProject } from '../../types';
import { useWorkflow } from '../generation/useWorkflow';
import { referenceCards, supportsReferences } from '../generation/consistency';
import { readyMedia } from '../generation/workflow-inputs';
import { blankBook, saveScriptVersion, type BoardShot } from './book';
import { breakDown, shotPrompt } from './breakdown';
import BriefEditor, { type EditBook } from './BriefEditor';
import BoardEditor, { modelSeconds } from './BoardEditor';
import SourceEditor from './SourceEditor';
import { restoreFromVersion } from './review';
import ScriptVersions from './ScriptVersions';
import Icon from '../../ui/Icon';
import './production.css';

type Props = {
  project: ProjectState;
  update: UpdateProject;
  workflow: ReturnType<typeof useWorkflow>;
  busy: boolean;
};
export default function ProductionEntry(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="fo-plan-preview fo-production-entry"
        onClick={() => setOpen(true)}
      >
        {msg('剧本与分镜', 'Script and storyboard')}
      </button>
      {open && <ProductionEditor {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function ProductionEditor({
  project,
  update,
  workflow,
  busy,
  onClose,
}: Props & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState('原稿');
  const [notice, setNotice] = useState('');
  const book = project.production ?? blankBook();
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const edit: EditBook = change =>
    update(d => {
      change((d.production ??= blankBook()));
    });
  function split() {
    try {
      const episodes = breakDown(book.script.source, book.script.target);
      update(d => {
        const b = (d.production ??= blankBook());
        if (b.script.episodes.length)
          d.scriptVersions = saveScriptVersion(d.scriptVersions ?? [], '重新拆分前', b.script);
        b.script.episodes = episodes;
      });
      setNotice('已拆为 ' + episodes.length + ' 集');
      setTab('分镜');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '拆分失败');
    }
  }
  function plan(shots: BoardShot[], video: boolean, episodeId: string) {
    try {
      const lines: string[] = [];
      const settings = shots.map(s => {
        const product = book.products.find(p => p.id === s.productId);
        lines.push(shotPrompt(s, book, product, 'image'));
        const id = product?.imageId;
        if (id) {
          if (!supportsReferences(workflow.config.provider))
            throw new Error('商品参考图需要支持参考图的图片供应商');
          const card = project.cards.find(c => c.id === id);
          if (!card || card.kind !== 'image' || !readyMedia(card))
            throw new Error('商品参考图无法读取，请到商品资料重新选择');
        }
        return {
          duration: modelSeconds(s.seconds, workflow.config),
          lineAtGeneration: boardLine(episodeId, s),
          ...(video && { videoPrompt: shotPrompt(s, book, product, 'video') }),
          references: id
            ? [...new Set([...referenceCards(project).map(c => c.id), id])]
            : undefined,
        };
      });
      workflow.plan(lines.join('\n'), video, undefined, settings);
      onClose();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '准备镜头计划失败');
    }
  }
  return (
    <dialog
      ref={dialog}
      className="fo-production-dialog"
      aria-label={msg('剧本与分镜', 'Script and storyboard')}
      onCancel={e => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={e => {
        if (e.key === 'Escape') e.stopPropagation();
      }}
    >
      <header>
        <h2>{msg('剧本与分镜', 'Script and storyboard')}</h2>
        <button
          type="button"
          aria-label={msg('关闭剧本与分镜', 'Close script and storyboard')}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      <nav aria-label="剧本工具">
        {['原稿', '分镜', '广告资料', '剧本版本'].map(t => (
          <button
            type="button"
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              setNotice('');
              setTab(t);
            }}
          >
            {t}
          </button>
        ))}
      </nav>
      {notice && (
        <p role="status" className="fo-production-status">
          {notice}
        </p>
      )}
      {tab === '原稿' && (
        <SourceEditor
          script={book.script}
          notes={project.notes?.filter(n => n.kind === 'script') ?? []}
          onChange={patch => edit(b => Object.assign(b.script, patch))}
          onBreak={split}
          report={setNotice}
        />
      )}
      {tab === '分镜' && (
        <BoardEditor
          book={book}
          config={workflow.config}
          busy={busy}
          hasPlan={!!project.workflow && project.workflow.status !== 'completed'}
          edit={edit}
          onPlan={plan}
        />
      )}
      {tab === '广告资料' && <BriefEditor book={book} cards={project.cards} edit={edit} />}
      {tab === '剧本版本' && (
        <ScriptVersions
          book={book}
          versions={project.scriptVersions ?? []}
          onImport={draft =>
            update(d => {
              d.scriptVersions = [...(d.scriptVersions ?? []).slice(-7), draft];
            })
          }
          onSave={name => {
            update(d => {
              d.scriptVersions = saveScriptVersion(d.scriptVersions ?? [], name, book.script);
            });
            setNotice('已保存剧本版本');
          }}
          onRestore={(id, field) => {
            update(d => restoreFromVersion(d, id, field));
            setNotice(field ? '已恢复选中的字段' : '已恢复选中的剧本');
          }}
        />
      )}
    </dialog>
  );
}
