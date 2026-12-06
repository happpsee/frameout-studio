// The 阿里云百炼 key, shown when videos are made with 万相.
import { useState } from 'react';
import { PROVIDER_KEY_PAGES } from '@frameout/shared';
import { msg } from '../../i18n';
import { saveWanKey, wanKeyValue } from './account';
import { canRememberKeys } from './secrets';

export default function WanKey() {
  const [key, setKey] = useState(wanKeyValue);
  const [remember, setRemember] = useState(true);
  const [saved, setSaved] = useState(false);
  const save = () => void saveWanKey(key, remember).then(() => setSaved(true));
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
        {msg(
          '万相图生视频 720P 有声约 0.3 元/秒，比 Seedance 便宜。在阿里云百炼开通万相，再创建 API Key 填在这里。',
          'Wan image-to-video with sound is about ¥0.3 a second at 720P. Turn on Wan in Alibaba Cloud Model Studio, then create an API key.',
        )}{' '}
        <a href={PROVIDER_KEY_PAGES.dashscope} target="_blank" rel="noreferrer">
          {msg('去百炼控制台', 'Open the console')}
        </a>
      </span>
      <label>
        <span>{msg('百炼 API Key', 'Model Studio API key')}</span>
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
      <button type="button" disabled={!key.trim() && !wanKeyValue()} onClick={save}>
        {saved ? msg('已保存', 'Saved') : msg('保存', 'Save')}
      </button>
    </div>
  );
}
