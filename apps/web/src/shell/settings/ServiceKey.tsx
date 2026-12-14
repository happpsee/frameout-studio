// A key for one capability's own service: 阿里云百炼, 可灵, Vidu or a service the operator added
// when videos are made there, DeepSeek when the director's text work goes there.
import { useState } from 'react';
import { KLING_JWT_SCHEME, PROVIDER_KEY_PAGES } from '@frameout/shared';
import { msg } from '../../i18n';
import {
  deepseekKeyValue,
  klingKeyValue,
  minimaxKeyValue,
  saveDeepseekKey,
  saveKlingKey,
  saveMinimaxKey,
  saveViduKey,
  saveWanKey,
  viduKeyValue,
  wanKeyValue,
} from './account';
import { canRememberKeys } from './secrets';
import { customKeyValue, saveCustomKey } from './custom-videos';
import type { CustomVideoManifest } from '@frameout/shared';

const SERVICES = {
  wan: {
    value: wanKeyValue,
    save: saveWanKey,
    page: PROVIDER_KEY_PAGES.dashscope,
    about: () =>
      msg(
        '万相图生视频 720P 有声约 0.3 元/秒，比 Seedance 便宜。在阿里云百炼开通万相，再创建 API Key 填在这里。',
        'Wan image-to-video with sound is about ¥0.3 a second at 720P. Turn on Wan in Alibaba Cloud Model Studio, then create an API key.',
      ),
    console: () => msg('去百炼控制台', 'Open the console'),
    label: () => msg('百炼 API Key', 'Model Studio API key'),
  },
  kling: {
    value: klingKeyValue,
    save: saveKlingKey,
    page: PROVIDER_KEY_PAGES.kling,
    about: () =>
      msg(
        '可灵 2.6 无声 720P 约 0.3 元/秒，可从文字或首帧生成。在可灵开发者平台新建 API Key 填在这里。',
        'Kling 2.6 without sound is about ¥0.3 a second at 720P, from words or a first frame. Create an API key on the Kling developer platform.',
      ),
    console: () => msg('去可灵开发者平台', 'Open the console'),
    label: () => msg('可灵 API Key', 'Kling API key'),
  },
  minimax: {
    value: minimaxKeyValue,
    save: saveMinimaxKey,
    page: PROVIDER_KEY_PAGES.minimax,
    about: () =>
      msg(
        '海螺 H3 极速版 768P 有声约 0.4 元/秒，可从文字或首帧生成。在 MiniMax 开放平台创建 API Key 填在这里。',
        'Hailuo H3 Highspeed with sound is about ¥0.4 a second at 768P, from words or a first frame. Create an API key on the MiniMax platform.',
      ),
    console: () => msg('去 MiniMax 开放平台', 'Open the console'),
    label: () => msg('MiniMax API Key', 'MiniMax API key'),
  },
  vidu: {
    value: viduKeyValue,
    save: saveViduKey,
    page: PROVIDER_KEY_PAGES.vidu,
    about: () =>
      msg(
        'Vidu Q3 Turbo 无声 720P 约 0.38 元/秒，可从文字或首帧生成。在 Vidu 开放平台创建 API Key 填在这里。',
        'Vidu Q3 Turbo without sound is about ¥0.38 a second at 720P, from words or a first frame. Create an API key on the Vidu platform.',
      ),
    console: () => msg('去 Vidu 开放平台', 'Open the console'),
    label: () => msg('Vidu API Key', 'Vidu API key'),
  },
  deepseek: {
    value: deepseekKeyValue,
    save: saveDeepseekKey,
    page: PROVIDER_KEY_PAGES.deepseek,
    about: () =>
      msg(
        '拆分镜、按集规划、改写提示词、剪辑助手这些文字工作交给 DeepSeek，很便宜。DeepSeek 不看图，要看画面的对话仍用上面的服务。',
        'Breakdowns, episode plans, prompt rewrites and the edit assistant go to DeepSeek. It reads no pictures, so questions about a picture use the service above.',
      ),
    console: () => msg('去 DeepSeek 控制台', 'Open the console'),
    label: () => msg('DeepSeek API Key', 'DeepSeek API key'),
  },
};

type Service = Omit<(typeof SERVICES)[keyof typeof SERVICES], 'page'> & { page: string };

/** The operator's video service: no console of its own to link to. */
const customService = (video: CustomVideoManifest): Service => ({
  value: () => customKeyValue(video),
  save: (key, remember) => saveCustomKey(video, key, remember),
  page: '',
  about: () =>
    msg(
      `「${video.label}」使用模型 ${video.defaultModel}。凭据仅用于 ${video.baseUrl}，价格以服务商为准。`,
      `"${video.label}" uses model ${video.defaultModel}. Credentials are scoped to ${video.baseUrl}. Check the provider for pricing.`,
    ),
  console: () => '',
  label: () =>
    video.authScheme === KLING_JWT_SCHEME
      ? 'Access Key:Secret Key'
      : msg(`${video.label} 的 Key`, `${video.label} key`),
});

export default function ServiceKey({
  service,
}: {
  service: keyof typeof SERVICES | CustomVideoManifest;
}) {
  const own = typeof service === 'string' ? SERVICES[service] : customService(service);
  const [key, setKey] = useState(own.value);
  const [remember, setRemember] = useState(true);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const save = () => {
    setError('');
    void own.save(key, remember).then(
      () => setSaved(true),
      reason =>
        setError(
          reason instanceof Error ? reason.message : msg('保存 Key 失败', 'Could not save the key'),
        ),
    );
  };
  return (
    <div
      className="fo-account-wan"
      onKeyDown={event => {
        // Inside the settings form, Enter saves this key rather than the whole form.
        if (event.key === 'Enter') {
          event.preventDefault();
          save();
        }
      }}
    >
      <span>
        {own.about()}{' '}
        {own.page && (
          <a href={own.page} target="_blank" rel="noreferrer">
            {own.console()}
          </a>
        )}
      </span>
      <label>
        <span>{own.label()}</span>
        <input
          type="password"
          autoComplete="off"
          value={key}
          onChange={event => {
            setKey(event.target.value);
            setSaved(false);
          }}
        />
      </label>
      {canRememberKeys() && (
        <label className="fo-account-remember">
          <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
          {msg('在这台电脑上记住', 'Remember on this computer')}
        </label>
      )}
      <button type="button" disabled={!key.trim() && !own.value()} onClick={save}>
        {saved ? msg('已保存', 'Saved') : msg('保存', 'Save')}
      </button>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
