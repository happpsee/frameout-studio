import { msg } from '../../i18n';
import { Fragment, useEffect, useRef } from 'react';
import { closeOnBackdropClick } from '../../ui/dialog';
import { isDesktop } from '../../platform';
import Icon from '../../ui/Icon';
import '../../styles/help-steps.css';

/** Each line of a shortcut description is rendered on its own row. */
const shortcuts = (): { action: string; keys: string[] }[] => [
  {
    action: msg('平移画布', 'Pan the canvas'),
    keys: [
      msg(
        '滚轮 / 触控板滚动 · 拖动空白处',
        'Scroll with a wheel or trackpad, or drag the background',
      ),
      msg('空格 + 拖动，或鼠标中键', 'Hold Space and drag, or drag with the middle button'),
    ],
  },
  {
    action: msg('缩放画布', 'Zoom'),
    keys: [
      msg('触控板捏合 · ⌘ / Ctrl + 滚轮', 'Pinch the trackpad or ⌘ / Ctrl + scroll'),
      msg('⌘ / Ctrl ＋ / −，或点击比例', '⌘ / Ctrl + or −, or click the zoom level'),
    ],
  },
  {
    action: msg('触屏操作', 'Touch gestures'),
    keys: [msg('单指拖动 · 双指平移与缩放', 'Drag with one finger; pan and zoom with two')],
  },
  {
    action: msg('查看素材', 'View an asset'),
    keys: [msg('单击选择，双击预览', 'Click to select, double-click to preview')],
  },
  {
    action: msg('选择多个', 'Select multiple assets'),
    keys: [
      msg(
        '⇧ Shift + 单击 · ⇧ Shift + 拖动空白处框选',
        'Shift-click or Shift-drag the background to select an area',
      ),
      msg('选中后可一起拖动、删除', 'Drag or delete the selection together'),
    ],
  },
  {
    action: msg('文本和脚本', 'Text and scripts'),
    keys: [
      msg(
        '左侧工具栏添加，拖标题条移动',
        'Add a card from the left toolbar and drag its title to move it',
      ),
      msg(
        '脚本每行一个镜头，可整组生成',
        'Write one shot per line in a script to generate them as a batch',
      ),
    ],
  },
  { action: msg('撤销 / 重做', 'Undo / redo'), keys: ['⌘ / Ctrl Z · ⇧ ⌘ / Ctrl Z'] },
  {
    action: msg('删除素材', 'Delete an asset'),
    keys: [msg('选中后按 Delete / Backspace', 'Select it and press Delete or Backspace')],
  },
  {
    action: msg('适应画布', 'Fit to view'),
    keys: [msg('按 0，或点击适应按钮', 'Press 0 or click Fit to view')],
  },
];

/** The shortest path from an empty canvas to an exported film. */
const firstFilmSteps = (): { title: string; detail: string }[] => [
  {
    title: msg('连上火山方舟', 'Connect to Volcengine Ark'),
    detail: msg(
      '点「API 设置」，选火山方舟，填入 API Key。Key 在火山方舟控制台的「API Key 管理」里创建，生成按次收费。',
      'Open API settings, choose Volcengine Ark and enter a key from API Key Management in the Ark console. Your provider charges for each generation.',
    ),
  },
  {
    title: msg('先出画面，再让它动', 'Create a still, then animate it'),
    detail: msg(
      '在输入框写一句描述，生成图片。选中满意的一张，点「图生视频」。',
      'Describe a shot and generate an image. Select a take you like and choose Image to video.',
    ),
  },
  {
    title: msg('排成片，导出', 'Arrange and export'),
    detail: msg(
      '选中素材点「加入成片」，在成片区排好顺序，「预览成片」看一遍，再「导出成片」。',
      'Select an asset and choose Add to film. Arrange the shots, preview the sequence and export your film.',
    ),
  },
];

interface HelpDialogProps {
  open: boolean;
  onClose: () => void;
  /** Desktop only: return to the product introduction. */
  onShowIntro: () => void;
}

export default function HelpDialog({ open, onClose, onShowIntro }: HelpDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const desktop = isDesktop();

  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="fo-help-dialog"
      aria-labelledby="fo-help-heading"
      onCancel={onClose}
      onClose={onClose}
      onClick={closeOnBackdropClick(onClose)}
    >
      <button
        type="button"
        className="fo-icon-button fo-help-close"
        aria-label={msg('关闭使用指南', 'Close user guide')}
        onClick={onClose}
      >
        <Icon name="x" />
      </button>
      <span className="fo-eyebrow">{msg('使用指南', 'User guide')}</span>
      <h2 id="fo-help-heading">
        {msg('把想法摊开，', 'Lay out the ideas.')}
        <br />
        {msg('再把故事连起来。', 'Cut them into a story.')}
      </h2>
      <p>
        {msg(
          '画布用来探索和比较。只有加入下方成片区的镜头，才会按顺序播放。',
          'Use the canvas to explore and compare. Add shots to the film strip below to play them in order.',
        )}
      </p>
      <section className="fo-help-steps" aria-labelledby="fo-help-steps-heading">
        <h3 id="fo-help-steps-heading">
          {msg('三步做出第一条片', 'Your first film in three steps')}
        </h3>
        <ol>
          {firstFilmSteps().map(({ title, detail }) => (
            <li key={title}>
              <strong>{title}</strong>
              <span>{detail}</span>
            </li>
          ))}
        </ol>
      </section>
      <details className="fo-help-paths">
        <summary>剧本、素材与交付入口</summary>
        <dl>
          <div>
            <dt>剧本拆镜</dt>
            <dd>打开「镜头计划 → 剧本与分镜」，导入长稿，编辑分镜并预览本批计划。</dd>
          </div>
          <div>
            <dt>素材与构图</dt>
            <dd>
              「素材」提供本机素材库、手绘标注、故事板切图和机位预演。选中图片可在「导演对话」里提问。
            </dd>
          </div>
          <div>
            <dt>声音与剪辑</dt>
            <dd>在成片区打开「声音与交付」，录制旁白、交换 SRT，或导出 Shotcut 工程。</dd>
          </div>
          <div>
            <dt>客户审片</dt>
            <dd>
              导出 MP4 后下载只读审片包，将返回的意见文件合并到「审片意见」。项目列表可查看待办。
            </dd>
          </div>
        </dl>
      </details>
      <h3 className="fo-help-subheading">{msg('画布操作', 'Canvas controls')}</h3>
      <dl>
        {shortcuts().map(({ action, keys }) => (
          <div key={action}>
            <dt>{action}</dt>
            <dd>
              {keys.map((line, index) => (
                <Fragment key={line}>
                  {index > 0 && <br />}
                  {line}
                </Fragment>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      <div className="fo-help-note">
        <strong>
          {msg('从参考图到镜头，再到你的故事。', 'From reference to shot to finished film.')}
        </strong>
        <span>
          {msg(
            '生成图片和视频前，请在 API 设置中填写供应商密钥。',
            'Enter your provider key in API settings before generating images or video. ',
          )}
          {desktop
            ? msg(
                '项目和本地素材自动保存到本机。供应商临时链接请及时下载。',
                'Projects and imported media are saved on this computer. Download files from temporary provider links before they expire. ',
              )
            : msg(
                '素材保存在本浏览器或供应商临时链接，请及时下载。',
                'Media stays in this browser or at temporary provider links. Download important files before the links expire. ',
              )}
          {msg(
            '成片区支持顺序预览，也可以导出为 MP4，保留视频片段自带的声音。',
            'Preview the sequence in order or export an MP4 with the original clip audio.',
          )}
        </span>
      </div>
      {desktop && (
        <button
          type="button"
          className="fo-help-intro"
          onClick={() => {
            onClose();
            onShowIntro();
          }}
        >
          {msg('查看产品介绍', 'View product tour')} <Icon name="arrow-up-right" />
        </button>
      )}
      <button type="button" className="fo-primary-button" onClick={onClose}>
        {msg('开始探索', 'Start exploring')} <Icon name="arrow-up-right" />
      </button>
    </dialog>
  );
}
