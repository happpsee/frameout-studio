import { msg } from '../../i18n';
import { useRef, useState, type FormEvent } from 'react';
import type { ProjectState, UpdateProject } from '../../types';
import ArchiveDialog from '../project/ArchiveDialog';
import { uid } from '../project/project';
import { downloadFile } from '../../ui/download-file';
import { mergeReviews, readReviews, type ShotReview } from './reviews';
import './reviews.css';

type Props = { project: ProjectState; update: UpdateProject; initialShot?: string };
export default function ShotReviews(props: Props) {
  const [open, setOpen] = useState(false);
  const pending = props.project.reviews?.filter(
    thread => !thread.resolved && (!props.initialShot || thread.shotId === props.initialShot),
  ).length;
  return (
    <>
      <button type="button" className="fo-review-button" onClick={() => setOpen(true)}>
        {msg('审片意见', 'Shot feedback')}
        {pending ? `（${pending}）` : ''}
      </button>
      {open && <ReviewDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

export function ReviewDialog({
  project,
  update,
  initialShot,
  close,
}: Props & { close: () => void }) {
  const [target, setTarget] = useState(initialShot ?? '');
  const [filter, setFilter] = useState('open');
  const [author, setAuthor] = useState('');
  const [text, setText] = useState('');
  const [reply, setReply] = useState('');
  const reviews = project.reviews ?? [];
  const items = reviews.filter(
    thread =>
      (!target || thread.shotId === target) &&
      (filter === 'all' || (filter === 'resolved') === thread.resolved),
  );
  const shots = project.sequence.map((shot, index) => ({
    id: shot.id,
    name: `${index + 1} · ${project.cards.find(card => card.id === shot.cardId)?.name ?? '镜头'}`,
  }));
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || (!reply && !target)) return;
    const message = {
      id: uid(),
      author: author.trim() || '审片人',
      text: text.trim(),
      at: Date.now(),
    };
    update(draft => {
      const list = (draft.reviews ??= []);
      if (reply) list.find(thread => thread.id === reply)?.messages.push(message);
      else
        list.push({
          id: uid(),
          shotId: target,
          messages: [message],
          resolved: false,
          statusAt: message.at,
        });
    });
    setText('');
    setReply('');
    setFilter('all');
  }
  function toggle(thread: ShotReview) {
    update(draft => {
      const item = draft.reviews?.find(value => value.id === thread.id);
      if (item) {
        item.resolved = !item.resolved;
        item.statusAt = Math.max(Date.now(), item.statusAt + 1);
      }
    });
  }
  return (
    <ArchiveDialog title={msg('审片意见', 'Shot feedback')} busy={false} onClose={close}>
      <div className="fo-review-form">
        <label>
          镜头
          <select
            aria-label="镜头"
            value={target}
            onChange={e => {
              setTarget(e.target.value);
              setReply('');
            }}
          >
            <option value="">{msg('全部镜头', 'All shots')}</option>
            {target && !shots.some(shot => shot.id === target) && (
              <option value={target}>已移除的镜头</option>
            )}
            {shots.map(shot => (
              <option key={shot.id} value={shot.id}>
                {shot.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          状态
          <select aria-label="状态" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="open">{msg('待处理', 'Open')}</option>
            <option value="resolved">{msg('已解决', 'Resolved')}</option>
            <option value="all">{msg('全部', 'All')}</option>
          </select>
        </label>
        <ReviewThreads items={items} shots={shots} reply={setReply} toggle={toggle} />
        <form onSubmit={submit}>
          <label>
            {msg('署名', 'Name')}
            <input
              maxLength={80}
              value={author}
              placeholder="审片人"
              onChange={e => setAuthor(e.target.value)}
            />
          </label>
          <label>
            {reply ? msg('回复意见', 'Reply') : msg('新增意见', 'New comment')}
            <textarea
              rows={2}
              maxLength={4000}
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </label>
          {reply && (
            <button type="button" onClick={() => setReply('')}>
              取消回复
            </button>
          )}
          <button
            type="submit"
            disabled={!text.trim() || (!reply && !shots.some(shot => shot.id === target))}
          >
            {reply ? msg('保存回复', 'Save reply') : '添加到此镜头'}
          </button>
        </form>
        <ReviewExchange
          project={project}
          update={update}
          onImported={() => {
            setFilter('all');
            setTarget('');
            setReply('');
          }}
        />
      </div>
    </ArchiveDialog>
  );
}

function ReviewExchange({
  project,
  update,
  onImported,
}: Pick<Props, 'project' | 'update'> & { onImported: () => void }) {
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const reviews = project.reviews ?? [];
  async function importFile(file: File) {
    try {
      const data = JSON.parse(await file.text());
      if (data.format !== 'frameout-reviews-v1' || !Array.isArray(data.reviews)) throw Error();
      const incoming = readReviews(data.reviews);
      if (incoming.length !== data.reviews.length) throw Error();
      const { skipped } = mergeReviews(reviews, incoming, project.sequence);
      update(draft => {
        draft.reviews = mergeReviews(draft.reviews ?? [], incoming, draft.sequence).reviews;
      });
      setNotice(`已核对 ${incoming.length - skipped} 条意见，${skipped} 条找不到对应镜头。`);
      onImported();
    } catch {
      setNotice('无法读取审片意见，请选择帧外导出的审片 JSON。');
    }
  }
  return (
    <>
      {' '}
      <footer>
        <button type="button" onClick={() => input.current?.click()}>
          {msg('合并意见文件', 'Import feedback')}
        </button>
        <button
          type="button"
          disabled={!reviews.length}
          onClick={() =>
            downloadFile(
              new Blob([JSON.stringify({ format: 'frameout-reviews-v1', reviews })], {
                type: 'application/json',
              }),
              project.title + '-审片.json',
            )
          }
        >
          {msg('导出意见', 'Export feedback')}
        </button>
      </footer>
      <input
        ref={input}
        type="file"
        accept=".json"
        hidden
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void importFile(file);
        }}
      />
      {notice && <p role="status">{notice}</p>}
    </>
  );
}

function ReviewThreads({
  items,
  shots,
  reply,
  toggle,
}: {
  items: ShotReview[];
  shots: { id: string; name: string }[];
  reply: (id: string) => void;
  toggle: (thread: ShotReview) => void;
}) {
  return (
    <div className="fo-review-threads">
      {items.length === 0 && <p>没有符合条件的意见。</p>}
      {items.map(thread => (
        <article key={thread.id}>
          <strong>
            {shots.find(shot => shot.id === thread.shotId)?.name ?? '已移除的镜头'} ·{' '}
            {thread.resolved ? msg('已解决', 'Resolved') : msg('待处理', 'Open')}
          </strong>
          {thread.messages.map(message => (
            <p key={message.id}>
              <b>{message.author}</b> {message.text}
            </p>
          ))}
          <button type="button" onClick={() => reply(thread.id)}>
            {msg('回复', 'Reply')}
          </button>
          <button type="button" onClick={() => toggle(thread)}>
            {thread.resolved ? msg('重新打开', 'Reopen') : msg('标记已解决', 'Resolve')}
          </button>
        </article>
      ))}
    </div>
  );
}
