import { useId } from 'react';
import { msg } from '../../i18n';
import { directionKeys, directionLabels, type Direction, type Directions } from './shot-directions';

const choices: Record<Direction, [string, string, string]> = {
  framing: [
    'Shot size',
    '远景 全景 中景 近景 特写',
    'Extreme wide|Wide|Medium|Medium close-up|Close-up',
  ],
  angle: [
    'Camera angle',
    '平视 俯拍 仰拍 顶拍 过肩',
    'Eye level|High angle|Low angle|Overhead|Over the shoulder',
  ],
  motion: [
    'Camera movement',
    '固定 推进 拉远 横移 摇镜 跟拍 手持',
    'Locked off|Push in|Pull back|Truck|Pan|Tracking|Handheld',
  ],
  lighting: [
    'Lighting',
    '自然光 柔光 侧光 逆光 低调光 霓虹光',
    'Natural light|Soft light|Side light|Backlight|Low key|Neon',
  ],
  grading: [
    'Color grade',
    '暖色 冷色 黑白 高对比 低饱和 胶片色',
    'Warm|Cool|Black and white|High contrast|Desaturated|Film look',
  ],
  transition: [
    'Transition',
    '硬切 淡入 淡出 叠化 匹配剪辑',
    'Cut|Fade in|Fade out|Dissolve|Match cut',
  ],
  music: [
    'Music mood',
    '静谧 轻快 紧张 悬疑 伤感 激昂 无配乐',
    'Calm|Playful|Tense|Mysterious|Melancholy|Triumphant|No score',
  ],
  effects: [
    'Sound effects',
    '脚步声 风声 雨声 关门声 钟声 无音效',
    'Footsteps|Wind|Rain|Door closing|Bell|No effects',
  ],
  emotion: [
    'Dialogue emotion',
    '平静 喜悦 紧张 愤怒 惊讶 悲伤',
    'Calm|Joyful|Anxious|Angry|Surprised|Sad',
  ],
  tone: [
    'Tone of voice',
    '轻声 低沉 急促 迟疑 坚定 讽刺',
    'Soft|Deep|Hurried|Hesitant|Firm|Sarcastic',
  ],
};

/** Suggestions never constrain custom or director-written directions. */
export default function DirectionFields({
  shot,
  change,
  delivery = false,
}: {
  shot: Partial<Directions>;
  change: (patch: Partial<Directions>) => void;
  delivery?: boolean;
}) {
  const prefix = useId();
  return (
    <>
      {directionKeys
        .filter(key => delivery === (key === 'emotion' || key === 'tone'))
        .map(key => {
          const id = prefix + key;
          const [label, zh, en] = choices[key];
          const options = msg(zh.split(' ').join('|'), en).split('|');
          return (
            <label key={key}>
              {msg(directionLabels[key], label)}
              <input
                list={id}
                value={shot[key] ?? ''}
                maxLength={100}
                placeholder={msg('选择或输入', 'Choose or type')}
                onChange={event => change({ [key]: event.target.value })}
              />
              <datalist id={id}>
                {options.map(value => (
                  <option key={value} value={value} />
                ))}
              </datalist>
            </label>
          );
        })}
    </>
  );
}
