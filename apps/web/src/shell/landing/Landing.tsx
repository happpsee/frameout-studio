import LanguageSwitch from '../../ui/LanguageSwitch';
import { msg, useLocale } from '../../i18n';
import { useRef } from 'react';
import Icon from '../../ui/Icon';
import { useLandingMotion } from './useLandingMotion';
import { requestExample } from '../misc/examples';
import '../../styles/landing-zh.css';
import '../../styles/landing-examples.css';

interface LandingProps {
  onOpenStudio: () => void;
}
const ASSETS = '/assets/';
const inspirationFrames = () => [
  {
    id: 'forest' as const,
    image: 'forest-astronaut-960.webp',
    alt: msg('森林中的橙色头盔探索者', 'An explorer in an orange helmet in the forest'),
    name: msg('森林来信', 'Letters from the Forest'),
    note: msg('薄雾 · 森林', 'Mist · Forest'),
    tag: msg('科幻 / 自然', 'Sci-fi / Nature'),
  },
  {
    id: 'ocean' as const,
    image: 'still-ocean.webp',
    alt: msg('涌动的蓝绿色海浪', 'Rolling turquoise waves'),
    name: msg('潮汐之后', 'After the Tide'),
    note: msg('浪花 · 蓝绿', 'Sea foam · Teal'),
    tag: msg('情绪 / 纪录', 'Mood / Documentary'),
  },
  {
    id: 'city' as const,
    image: 'still-city.webp',
    alt: msg('夜色城市的光影', 'Light and shadow on city streets at night'),
    name: msg('夜游计划', 'Night Walk'),
    note: msg('夜色 · 城市', 'Night · City'),
    tag: msg('城市 / 漫游', 'City / Travel'),
  },
];

function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 44 44" fill="none" aria-hidden="true">
      <path
        d="M3 3h15v5H8v10H3V3Zm23 0h15v15h-5V8H26V3ZM3 26h5v10h10v5H3V26Zm33 0h5v15H26v-5h10V26Z"
        fill="currentColor"
      />
      <path d="m18 14 13 8-13 8V14Z" fill="currentColor" />
    </svg>
  );
}

function DisplayLine({ text, className = '' }: { text: string; className?: string }) {
  return (
    <span className={`motion-line ${className}`} aria-hidden="true">
      <span className="motion-line-inner">
        {Array.from(text, (letter, index) => (
          <span className="motion-letter" key={index}>
            {letter === ' ' ? '\u00a0' : letter}
          </span>
        ))}
      </span>
    </span>
  );
}

const phaseHeadings = () => [
  msg('先让想法，自由散落。', 'Give your ideas room to wander.'),
  msg('找到故事的第一个画面。', 'Find the frame that starts your story.'),
  msg('把镜头，连成你的故事。', 'Bring the shots together.'),
];
const phaseStatuses = () => [
  msg('给想法留点空间', 'Room for ideas'),
  msg('找到你的主镜头', 'Choose a key frame'),
  msg('镜头已连成故事', 'Sequence ready'),
];

function CanvasPreview({ onOpenStudio, phase }: LandingProps & { phase: number }) {
  return (
    <div className="motion-stage">
      <div className="motion-sticky">
        <div className="canvas-preview" id="canvas-preview">
          <div className="preview-topbar">
            <span className="preview-project">
              <Icon name="folder" /> {msg('森林来信', 'Letters from the Forest')}{' '}
              <span className="preview-separator">/</span>
              <span>{msg('画布示意', 'Canvas preview')}</span>
            </span>
            <span className="preview-save">
              <i className="status-dot" />
              <span>{phaseStatuses()[phase]}</span>
            </span>
          </div>
          <div className="preview-body">
            <span className="preview-label">{msg('氛围与瞬间', 'Mood board')}</span>
            <div className="preview-group">
              <span>{msg('森林来信 / 视觉探索', 'Letters from the Forest / Visual studies')}</span>
            </div>
            <div className="preview-note">
              {msg('不急着定稿。', 'Leave the edit open.')}
              <br />
              <span>{msg('先看看还有什么可能。', 'Try another possibility.')}</span>
              <i aria-hidden="true">↘</i>
            </div>
            <div className="preview-image preview-image-main">
              <img
                src={`${ASSETS}forest-astronaut-960.webp`}
                alt={msg(
                  '探索者穿行森林的电影画面',
                  'A cinematic still of an explorer walking through the forest',
                )}
                loading="lazy"
              />
              <span>
                <i className="status-dot" /> {msg('森林来信', 'Letters from the Forest')}{' '}
                <small>{msg('构图参考', 'Framing reference')}</small>
              </span>
            </div>
            <div className="preview-image preview-image-detail">
              <img
                src={`${ASSETS}forest-astronaut-960.webp`}
                alt={msg('森林薄雾与探索者的局部取景', 'A closer view of the explorer in the mist')}
                loading="lazy"
              />
              <span>{msg('换个角度', 'Another angle')}</span>
            </div>
            <div className="preview-image preview-image-ocean">
              <img
                src={`${ASSETS}still-ocean.webp`}
                alt={msg('海面与浪花的灵感素材', 'A close view of ocean waves')}
                loading="lazy"
              />
              <span>{msg('也许，去海边。', 'Maybe the coast.')}</span>
            </div>
            <div className="preview-cursor" aria-hidden="true">
              <svg viewBox="0 0 24 28">
                <path
                  d="m2 2 18 15-9 1-5 8Z"
                  fill="currentColor"
                  stroke="#151613"
                  strokeWidth="1.5"
                />
              </svg>
              <span>{msg('你的下一个想法', 'Your next idea')}</span>
            </div>
            <button className="preview-entry button button-lime" onClick={() => onOpenStudio()}>
              {msg('打开创作画布', 'Open the canvas')} <Icon name="maximize" />
            </button>
            <div className="motion-timeline" aria-hidden="true">
              {['forest-astronaut-960.webp', 'forest-astronaut-960.webp', 'still-ocean.webp'].map(
                (image, index) => (
                  <div className="motion-timeline-shot" key={index}>
                    <img src={`${ASSETS}${image}`} alt="" loading="lazy" />
                    <span>
                      {msg('镜头 0', 'Shot 0')}
                      {index + 1}
                    </span>
                  </div>
                ),
              )}
              <i className="motion-playhead" />
            </div>
          </div>
          <div className="preview-bottom">
            <span>{msg('参考图', 'Reference images')}</span>
            <Icon name="plus" />
            <span>{msg('镜头草稿', 'Shot drafts')}</span>
            <Icon name="plus" />
            <span>{msg('一闪而过的灵感', 'Passing ideas')}</span>
            <span className="preview-zoom">
              67% <Icon name="minus" />
              <Icon name="plus" />
            </span>
          </div>
        </div>
        <div className="motion-story-status">
          <div className="motion-story-heading">
            <b>0{phase + 1}</b>
            <span>{phaseHeadings()[phase]}</span>
          </div>
          <div className="motion-story-track" aria-hidden="true">
            {[
              msg('01 / 探索', '/ Explore'),
              msg('02 / 定格', '/ Frame'),
              msg('03 / 成片', '/ Sequence'),
            ].map((label, index) => (
              <span className={phase === index ? 'active' : undefined} key={label}>
                {label}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Landing({ onOpenStudio }: LandingProps) {
  const locale = useLocale();
  const rootRef = useRef<HTMLDivElement>(null);
  const { replayEntrance, phase } = useLandingMotion(rootRef);

  return (
    <div id="landing" ref={rootRef}>
      <a className="skip-link" href="#main">
        {msg('跳到主要内容', 'Skip to content')}
      </a>
      <header className="site-header">
        <a className="brand" href="#" aria-label={msg('帧外 FRAMEOUT 首页', 'FRAMEOUT home')}>
          <BrandMark />
          <span className="brand-word">
            FRAMEOUT{locale === 'zh-CN' && <span className="brand-zh">帧外</span>}
          </span>
        </a>
        <nav className="header-nav" aria-label={msg('主要导航', 'Main navigation')}>
          <a href="#how">{msg('创作方式', 'How it works')}</a>
          <a href="#showcase">{msg('灵感片场', 'Examples')}</a>
          <span className="nav-dot" aria-hidden="true" />
          <span className="prototype-label">{msg('影像工作台', 'Film studio')}</span>
        </nav>
        <div className="landing-header-actions">
          <LanguageSwitch />
          <button className="button button-lime header-start" onClick={() => onOpenStudio()}>
            {msg('开始创作', 'Start creating')} <Icon name="arrow-up-right" />
          </button>
        </div>
      </header>

      <main id="main">
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-topline">
            <span>
              <i className="status-dot" />{' '}
              {msg('给下一部短片的试验场', 'A playground for your next film')}
            </span>
            <span>{msg('想象之外，自由之内。', 'Imagine beyond the frame.')}</span>
          </div>
          <div className="hero-layout">
            <div className="hero-copy">
              <div className="headline-wrap">
                <h1 id="hero-title" aria-label={msg('Make a scene. 拍一场好戏。', 'Make a scene.')}>
                  <DisplayLine text="MAKE A" />
                  <DisplayLine text="SCENE." className="lime-text" />
                </h1>
                {locale === 'zh-CN' && <p className="hero-zh">拍一场好戏。</p>}
              </div>
              <div className="hero-description">
                <h2>
                  {msg('把灵感摊开。', 'Lay out your ideas.')}
                  <br />
                  {msg('让故事发生。', 'Find your story.')}
                </h2>
                <p>
                  {msg(
                    '从一张图，到一个镜头，再到你的故事。',
                    'Start with an image. Turn it into a shot.',
                  )}
                  <br />
                  {msg(
                    '在自由画布上，让每一个想法都有位置。',
                    'Give every idea a place on your canvas.',
                  )}
                </p>
              </div>
              <div className="hero-actions">
                <button className="button button-lime button-large" onClick={() => onOpenStudio()}>
                  {msg('打开创作画布', 'Open the canvas')} <Icon name="arrow-up-right" />
                </button>
                <span className="hero-action-note">
                  {msg('自由探索 · 随时撤销', 'Try a take. Undo anytime.')}
                  <br />
                  <small>
                    {msg(
                      '生成图片与视频 · 需要自备 API Key',
                      'Bring your own API key to generate images and video.',
                    )}
                  </small>
                </span>
              </div>
              <p className="hero-fit">
                {msg(
                  '适合想自己挑画面、排镜头的创作者。开始前需要一个火山方舟或 OpenAI 的 API Key，按次付费；导出的成片保留视频自带的声音，也可以从别的视频取声音替换或叠加，暂不支持字幕。',
                  'Choose your own frames and arrange the shots. Generate with a Volcengine Ark or OpenAI API key and pay your provider per request. Keep the original audio, replace it, or layer in sound from another clip. Subtitle export is not yet supported.',
                )}
              </p>
            </div>
            <div className="hero-art" id="hero-art">
              <div className="orbit-ring" aria-hidden="true" />
              <div className="hero-photo-frame">
                <div className="film-top">
                  <span>
                    <i /> {msg('画面练习 / 001', 'Frame study / 001')}
                  </span>
                  <span>16:9</span>
                </div>
                <div className="hero-photo">
                  <img
                    src={`${ASSETS}forest-astronaut.webp`}
                    srcSet={`${ASSETS}forest-astronaut-960.webp 960w, ${ASSETS}forest-astronaut.webp 1672w`}
                    sizes="(max-width: 900px) 100vw, 60vw"
                    alt={msg(
                      '戴橙色头盔的探索者站在薄雾森林中，原创科幻电影感画面',
                      'An explorer wearing an orange helmet stands in a misty forest',
                    )}
                    width="1672"
                    height="941"
                    fetchPriority="high"
                  />
                  {['tl', 'tr', 'bl', 'br'].map(position => (
                    <div className={`viewfinder-corner ${position}`} key={position} />
                  ))}
                  <span className="image-caption">
                    {msg('森林来信', 'Letters from the Forest')}
                    <span>{msg('示例画面', 'Sample frame')}</span>
                  </span>
                </div>
                <div className="film-bottom">
                  <span>{msg('日 / 外 / 森林', 'EXT. FOREST – DAY')}</span>
                  <span>{msg('想法的第一个画面。 ↗', 'Where a story begins. ↗')}</span>
                </div>
              </div>
              <div className="floating-note">
                <span className="note-pin" aria-hidden="true" />
                <span>{msg('如果……', 'What if…')}</span>
                <p>
                  {msg('森林里，', 'an astronaut')}
                  <br />
                  {msg('来了一位宇航员。', 'landed here?')}
                </p>
                <svg viewBox="0 0 100 40" aria-hidden="true">
                  <path
                    d="M4 9q33 39 82 7m-6-8 12 6-8 11"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
            </div>
          </div>
          <div className="hero-footer">
            <span className="scroll-cue">
              <Icon name="arrow-down" /> {msg('向下探索', 'Scroll to explore')}
            </span>
            <span>
              {msg(
                '自由画布 / AI 影像 / 镜头编排',
                'Freeform canvas / AI imagery / Shot sequencing',
              )}
            </span>
            <button
              className="motion-replay"
              aria-label={msg('重新播放首页开场动画', 'Replay the opening animation')}
              onClick={() => {
                window.scrollTo({ top: 0, behavior: 'instant' });
                replayEntrance();
              }}
            >
              <Icon name="undo" />
              <span>{msg('重播开场', 'Replay intro')}</span>
            </button>
          </div>
        </section>

        <div className="marquee" aria-hidden="true">
          <div className="marquee-track">
            {[0, 1].map(index => (
              <span style={{ display: 'contents' }} key={index}>
                <span>{msg('给想法多留点地方', 'Room for more ideas')}</span>
                <span className="marquee-spark">✳</span>
                <span className="outline-ink">{msg('创作少一点阻碍', 'Space to experiment')}</span>
                <span className="marquee-spark">✳</span>
              </span>
            ))}
          </div>
        </div>

        <section className="canvas-section paper-section" id="how" aria-labelledby="canvas-title">
          <div className="section-heading">
            <div>
              <span className="eyebrow">{msg('照你的思路来', 'Your process')}</span>
              <h2 id="canvas-title">
                {msg('思路自由，', 'An open mind.')}
                <br />
                {msg('画布也是。', 'An open canvas.')}
              </h2>
            </div>
            <div className="section-intro">
              <p>
                {msg(
                  '把参考、尝试和意外惊喜放在一起。',
                  'Keep references, experiments and unexpected finds together.',
                )}
                <br />
                {msg(
                  '随手摆，放心试，慢慢找到故事的样子。',
                  'Move things around until the story takes shape.',
                )}
              </p>
              <button className="text-button" onClick={() => onOpenStudio()}>
                {msg('进去动手试试', 'Try the canvas')} <Icon name="arrow-up-right" />
              </button>
            </div>
          </div>
          <CanvasPreview onOpenStudio={onOpenStudio} phase={phase} />
          <div className="process-list">
            <article>
              <span className="process-number">{msg('01 / 探索', '/ Explore')}</span>
              <h3>{msg('先有一个画面。', 'Start with a frame.')}</h3>
              <p>
                {msg(
                  '写下一点想象，或放进一张参考。',
                  'Write down an idea or add a reference image.',
                )}
                <br />
                {msg('从任何地方开始，都算开始。', 'Pick a detail that makes you curious.')}
              </p>
            </article>
            <article>
              <span className="process-number">{msg('02 / 尝试', '/ Experiment')}</span>
              <h3>{msg('给它一点变化。', 'Try another take.')}</h3>
              <p>
                {msg(
                  '试构图，换氛围，让画面动起来。',
                  'Change the framing or the mood. Set a still in motion.',
                )}
                <br />
                {msg(
                  '好的版本留下，其他的也不必丢。',
                  'Keep alternate takes on the canvas as you go.',
                )}
              </p>
            </article>
            <article>
              <span className="process-number">{msg('03 / 成片', '/ Sequence')}</span>
              <h3>{msg('把镜头连成故事。', 'Cut a sequence.')}</h3>
              <p>
                {msg('挑选、排序、调整节奏。', 'Pick the shots, order them and set the pace.')}
                <br />
                {msg('让散落的灵感，有一个完整的表达。', 'Watch your ideas play out together.')}
              </p>
            </article>
          </div>
        </section>

        <section className="showcase-section" id="showcase" aria-labelledby="showcase-title">
          <div className="section-heading">
            <div>
              <span className="eyebrow">{msg('几个起点', 'Starting points')}</span>
              <h2 id="showcase-title">
                {msg('先从一个', 'Start with a')}
                <br />
                <span className="lime-text">{msg('“万一呢？”', '“What if?”')}</span>
              </h2>
            </div>
            <p className="showcase-intro">
              {msg('森林、潮汐和夜色。', 'Forest, ocean or city lights.')}
              <br />
              {msg('你的第一个镜头会从哪里开始？', 'Where will your first shot begin?')}
            </p>
          </div>
          <div className="showcase-grid">
            {inspirationFrames().map(frame => (
              <button
                type="button"
                className="showcase-card"
                key={frame.id}
                aria-label={msg(`打开示例「${frame.name}」`, `Open the “${frame.name}” example`)}
                onClick={() => {
                  requestExample(frame.id);
                  onOpenStudio();
                }}
              >
                <span className="showcase-image">
                  <img src={`${ASSETS}${frame.image}`} alt={frame.alt} loading="lazy" />
                  <span className="showcase-tag">{frame.tag}</span>
                </span>
                <span className="showcase-meta">
                  <span>
                    {frame.name}
                    <small>{frame.note}</small>
                  </span>
                  <span>
                    {msg('打开示例', 'Open example')} <Icon name="arrow-up-right" />
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="final-cta" aria-labelledby="cta-title">
          <div className="cta-topline">
            <span>{msg('下一个画面，在等你。', 'Your next shot is waiting.')}</span>
            <span>
              {msg('没有标准答案，只有你的版本。', 'There’s more than one way to tell it.')}
            </span>
          </div>
          <div className="cta-main">
            <h2 id="cta-title">
              {msg('让它', 'Make it')}
              <br />
              <span className="outline-ink">{msg('发生。', 'happen.')}</span>
            </h2>
            <button
              className="cta-circle"
              onClick={() => onOpenStudio()}
              aria-label={msg('打开创作画布', 'Open the canvas')}
            >
              <Icon name="arrow-up-right" />
              <span>{msg('开始创作', 'Start creating')}</span>
            </button>
          </div>
          <div className="cta-bottom">
            <span>{msg('把没说完的故事，交给画面。', 'Let the next frame finish the story.')}</span>
            <span>{msg('画布上见。 ↗', 'See you on the canvas. ↗')}</span>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <a className="brand footer-brand" href="#">
          <span className="footer-brand-word">
            FRAMEOUT{locale === 'zh-CN' && <span>帧外</span>}
          </span>
        </a>
        <div>
          <span>
            {msg('一个关于影像与自由想象的实验。', 'An experiment in film and imagination.')}
          </span>
          <span>{msg('© 2026 FRAMEOUT · 影像工作台', '© 2026 FRAMEOUT · Film studio')}</span>
        </div>
        <a href="#main" className="back-to-top">
          {msg('回到顶部', 'Back to top')} <Icon name="arrow-up" />
        </a>
      </footer>
      <div className="motion-scroll-line" aria-hidden="true" />
    </div>
  );
}
