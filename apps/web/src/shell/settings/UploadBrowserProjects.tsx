import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import { browserUploadChoices, uploadBrowserProjects } from '../../core/project/upload-local';

export default function UploadBrowserProjects() {
  const [choices, setChoices] = useState(browserUploadChoices);
  const [selected, setSelected] = useState(new Set<string>());
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  if (!choices)
    return (
      <small role="alert">
        {msg(
          '无法读取项目列表，暂时不能上传浏览器项目。',
          'Could not read the project list. Browser uploads are unavailable.',
        )}
      </small>
    );
  if (!choices.length && !status && !problem) return null;

  async function upload() {
    if (active.current || !selected.size) return;
    const controller = new AbortController();
    active.current = controller;
    setProblem('');
    setStatus(msg('正在核对项目列表…', 'Checking the project list…'));
    setBusy(true);
    setStopping(false);
    const finished = new Set<string>();
    let skipped = 0;
    let copied = 0;
    try {
      await uploadBrowserProjects(
        (done, total) =>
          setStatus(msg(`正在上传 ${done}/${total}…`, `Uploading ${done}/${total}…`)),
        {
          selected,
          signal: controller.signal,
          onSkipped(ids) {
            skipped = ids.length;
            for (const id of ids) finished.add(id);
          },
          onUploaded(id) {
            copied++;
            finished.add(id);
          },
        },
      );
    } catch (cause) {
      setProblem(
        cause instanceof Error
          ? cause.message
          : msg('上传失败，请重试。', 'Upload failed. Please retry.'),
      );
    } finally {
      const summary = [];
      if (controller.signal.aborted && finished.size < selected.size)
        summary.push(msg('已停止', 'Stopped'));
      if (copied)
        summary.push(
          msg(
            `已上传 ${copied} 个项目`,
            `Uploaded ${copied} ${copied === 1 ? 'project' : 'projects'}`,
          ),
        );
      if (skipped)
        summary.push(
          msg(
            `已跳过 ${skipped} 个项目，列表已变化`,
            `Skipped ${skipped} due to project list changes`,
          ),
        );
      setStatus(summary.join(' · '));
      setChoices(items => items?.filter(item => !finished.has(item.id)) ?? null);
      setSelected(new Set([...selected].filter(id => !finished.has(id))));
      active.current = null;
      setBusy(false);
    }
  }

  const all = choices.length === selected.size;
  return (
    <div className="fo-account-upload">
      {choices.length > 0 && (
        <details>
          <summary>
            {msg(`浏览器项目（${choices.length}）`, `Browser projects (${choices.length})`)}
          </summary>
          <p>
            {msg(
              '将所选项目、历史版本和素材复制到当前账号。本机原件会保留。',
              'Copy selected projects, versions and media to this account. The originals stay in this browser.',
            )}
          </p>
          <div className="fo-account-upload-list">
            {choices.map(({ id, title }) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={selected.has(id)}
                  disabled={busy}
                  onChange={event => {
                    const next = new Set(selected);
                    if (event.currentTarget.checked) next.add(id);
                    else next.delete(id);
                    setSelected(next);
                  }}
                />
                <span>{title}</span>
              </label>
            ))}
          </div>
          <div className="fo-account-actions">
            {busy ? (
              <button
                type="button"
                disabled={stopping}
                onClick={() => {
                  setStopping(true);
                  active.current?.abort();
                }}
              >
                {stopping
                  ? msg('正在完成当前项目…', 'Finishing this project…')
                  : msg('完成当前项目后停止', 'Stop after this project')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setSelected(new Set(all ? [] : choices.map(item => item.id)))}
                >
                  {all ? msg('取消全选', 'Clear all') : msg('全选', 'Select all')}
                </button>
                <button
                  className="is-primary"
                  type="button"
                  disabled={!selected.size}
                  onClick={() => void upload()}
                >
                  {msg(`上传所选（${selected.size}）`, `Upload selected (${selected.size})`)}
                </button>
              </>
            )}
          </div>
        </details>
      )}
      {status && <span role="status">{status}</span>}
      {problem && <span role="alert">{problem}</span>}
    </div>
  );
}
