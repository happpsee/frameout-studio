import { msg } from '../../../i18n';
import { useEffect, useRef, useState } from 'react';
import type { DesktopBridge } from '@frameout/shared';
import type { Card } from '../../../types';
import { randomId } from '../../project/random-id';
import { usable } from './shelf';
import { upscaleInput } from './upscale-image';

type Props = {
  cards: Card[];
  selected?: Card;
  service: NonNullable<DesktopBridge['comfyUpscale']>;
  importFiles: (files: File[]) => Promise<string[]>;
  onClose: () => void;
};
const message = (e: unknown) => (e instanceof Error ? e.message : '超分处理失败。');
const imported = '已导入';
function useConnection(
  service: Props['service'],
  hasVideo: boolean,
  setNotice: (s: string) => void,
) {
  const [videoReady, setVideoReady] = useState(false);
  const [videoNotice, setVideoNotice] = useState('读取本机模型后可检查短视频节点。');
  const [port, setPort] = useState('8188');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const lookup = useRef(0);
  useEffect(
    () => () => {
      lookup.current++;
    },
    [],
  );
  function address(v: string) {
    lookup.current++;
    setPort(v);
    setModels([]);
    setVideoReady(false);
    setVideoNotice('读取本机模型后可检查短视频节点。');
    setModel('');
    setNotice('');
  }
  async function connect() {
    const ticket = ++lookup.current;
    setModels([]);
    setVideoReady(false);
    setVideoNotice('读取本机模型后可检查短视频节点。');
    setModel('');
    setNotice('正在读取模型…');
    try {
      const list = await service.models(Number(port));
      if (ticket !== lookup.current) return;
      setModels(list);
      setModel(list[0] ?? '');
      if (list.length && hasVideo) {
        try {
          if (!service.checkVideo || !service.runVideo)
            throw new Error('当前客户端版本仅支持图片超分。');
          await service.checkVideo(Number(port));
          if (ticket !== lookup.current) return;
          setVideoReady(true);
          setVideoNotice(
            '短片支持恒帧率 H.264 MP4。每条最长 10 秒、240 帧，单帧最多 207 万像素。分段放大后会复制原音轨并导入成片。分段文件保存在 ComfyUI 的 output/frameout。',
          );
        } catch (e) {
          if (ticket !== lookup.current) return;
          setVideoNotice(message(e));
        }
      }
      setNotice(
        list.length
          ? ''
          : '该实例没有超分权重。请在 ComfyUI 的 models/upscale_models 中安装模型后再读取。',
      );
    } catch (e) {
      if (ticket === lookup.current) setNotice(message(e));
    }
  }
  return { videoReady, videoNotice, port, model, models, setModel, address, connect };
}
function useUpscale({ cards, selected, service, importFiles }: Props) {
  const [media] = useState(() => cards.filter(c => c.kind !== 'audio' && usable(c)));
  const hasVideo = media.some(c => c.kind === 'video');
  const [notice, setNotice] = useState('');
  const connection = useConnection(service, hasVideo, setNotice);
  const { videoReady, port, model, models } = connection;
  const assets = media.filter(c => c.kind === 'image' || videoReady);
  const [ids, setIds] = useState<string[]>(
    selected && media.some(c => c.id === selected.id) ? [selected.id] : [],
  );
  const [status, setStatus] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const running = useRef('');
  const stopped = useRef(false);
  useEffect(
    () => () => {
      const id = running.current;
      running.current = '';
      if (id) void service.stop(id).catch(() => {});
    },
    [service],
  );
  const queue = assets.filter(c => ids.includes(c.id) && status[c.id] !== imported);
  async function run() {
    if (!queue.length || !models.includes(model) || running.current) return;
    const token = randomId();
    running.current = token;
    stopped.current = false;
    setBusy(true);
    setNotice('');
    let successes = 0;
    for (const c of queue) {
      if (running.current !== token || stopped.current) break;
      setStatus(s => ({ ...s, [c.id]: '处理中…' }));
      try {
        const png = await upscaleInput(c);
        if (running.current !== token || stopped.current) break;
        const video = c.kind === 'video';
        const submit = video ? service.runVideo : service.run;
        if (!submit) throw new Error('当前客户端版本缺少视频超分接口。');
        const result = await submit(Number(port), model, token, png);
        if (running.current !== token || stopped.current) break;
        const ids = await importFiles([
          new File([result], c.name + (video ? ' · 超分.mp4' : ' · 超分.png'), {
            type: video ? 'video/mp4' : 'image/png',
          }),
        ]);
        if (!ids.length) throw new Error('超分结果未能导入画布。');
        successes++;
        setStatus(s => ({ ...s, [c.id]: imported }));
      } catch (e) {
        if (running.current === token)
          setStatus(s => ({ ...s, [c.id]: stopped.current ? '已停止等待' : message(e) }));
      }
    }
    if (running.current === token) {
      running.current = '';
      setBusy(false);
      if (stopped.current)
        setStatus(values =>
          Object.fromEntries(
            Object.entries(values).map(([id, state]) => [
              id,
              state === '处理中…' ? '已停止等待' : state,
            ]),
          ),
        );
      setNotice(
        (stopped.current ? '已停止后续处理。已提交的 ComfyUI 任务可能继续完成。' : '') +
          '本次成功导入 ' +
          successes +
          ' / ' +
          queue.length +
          (queue.some(c => c.kind === 'video') ? ' 个。' : ' 张。'),
      );
    }
  }
  function stop() {
    const token = running.current;
    stopped.current = true;
    if (token) void service.stop(token).catch(() => {});
    setNotice('正在停止本次处理…');
  }
  return {
    assets,
    hasVideo,
    ...connection,
    ids,
    setIds,
    status,
    busy,
    notice,
    queue,
    run,
    stop,
  };
}
export default function UpscaleDialog(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const task = useUpscale(props);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="fo-art-dialog fo-upscale-dialog"
      aria-label={msg('批量 AI 超分', 'Batch AI upscaling')}
      onCancel={e => {
        e.preventDefault();
        props.onClose();
      }}
    >
      <header>
        <h2>{msg('批量 AI 超分', 'Batch AI upscaling')}</h2>
        <button
          type="button"
          aria-label={msg('关闭批量超分', 'Close batch upscaling')}
          onClick={props.onClose}
        >
          {msg('关闭', 'Close')}
        </button>
      </header>
      <label>
        本机 ComfyUI 端口
        <input
          type="number"
          min={1024}
          max={65535}
          value={task.port}
          disabled={task.busy}
          onChange={e => task.address(e.target.value)}
        />
      </label>
      <button type="button" onClick={() => void task.connect()} disabled={task.busy}>
        读取本机模型
      </button>
      {!!task.models.length && (
        <label>
          超分模型
          <select
            value={task.model}
            disabled={task.busy}
            onChange={e => task.setModel(e.target.value)}
          >
            {task.models.map(m => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
      )}
      {task.hasVideo && <small>{task.videoNotice}</small>}
      <fieldset disabled={task.busy}>
        <legend>待放大的项目素材</legend>
        {!!task.assets.length && (
          <button
            type="button"
            onClick={() =>
              task.setIds(task.ids.length === task.assets.length ? [] : task.assets.map(c => c.id))
            }
          >
            {task.ids.length === task.assets.length
              ? '取消全选'
              : task.videoReady
                ? '全选素材'
                : '全选图片'}
          </button>
        )}
        {task.assets.map(c => (
          <label key={c.id}>
            <input
              type="checkbox"
              checked={task.ids.includes(c.id)}
              onChange={e =>
                task.setIds(prev =>
                  e.target.checked ? [...prev, c.id] : prev.filter(x => x !== c.id),
                )
              }
            />
            {c.name}
            <small>{task.status[c.id]}</small>
          </label>
        ))}
        {!task.assets.length && <p>当前没有可处理的素材。</p>}
      </fieldset>
      <small>发送到 127.0.0.1:{task.port}，使用所选模型依次处理。结果作为新素材导入画布。</small>
      <footer>
        {task.busy ? (
          <button type="button" onClick={task.stop}>
            停止处理
          </button>
        ) : (
          <button
            type="button"
            className="fo-primary-button"
            disabled={!task.model || !task.queue.length}
            onClick={() => void task.run()}
          >
            开始超分（{task.queue.length} {task.queue.some(c => c.kind === 'video') ? '个' : '张'}）
          </button>
        )}
      </footer>
      {task.notice && <p role="status">{task.notice}</p>}
    </dialog>
  );
}
