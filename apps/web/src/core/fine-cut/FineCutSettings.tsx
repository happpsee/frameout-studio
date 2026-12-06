// 精剪设置: the user's own AI MediaKit key, the TOS bucket the editor keeps clips in, and an
// access key pair that may write there. Shown the first time 精剪 opens, and from its header.
import { useState } from 'react';
import { msg } from '../../i18n';
import { canRememberKeys } from '../../shell/settings/secrets';
import { saveConnection, validStorage, type FineCutConnection } from './connection';

const FIELDS = [
  ['mediakitKey', 'AI MediaKit API Key', 'AI MediaKit 控制台 → API Key 管理', true],
  ['storage', msg('TOS 存储位置', 'TOS location'), 'tos://my-bucket/frameout', false],
  [
    'accessKey',
    'Access Key ID',
    msg('能写这个桶的访问密钥', 'A key that may write to the bucket'),
    true,
  ],
  ['secretKey', 'Secret Access Key', '', true],
] as const;

export default function FineCutSettings(props: {
  connection: FineCutConnection;
  onSaved: (connection: FineCutConnection) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(props.connection);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const complete =
    value.mediakitKey.trim() &&
    validStorage(value.storage) &&
    value.accessKey.trim() &&
    value.secretKey.trim();
  return (
    <form
      className="fo-fine-cut-settings"
      aria-label={msg('精剪设置', 'Fine cut settings')}
      onSubmit={event => {
        event.preventDefault();
        if (!complete) return;
        saveConnection(value, remember).then(props.onSaved, (caught: unknown) =>
          setError(caught instanceof Error ? caught.message : msg('没能保存', 'Could not save')),
        );
      }}
    >
      <h2>{msg('连接火山引擎剪辑', 'Connect the Volcengine editor')}</h2>
      <p>
        {msg(
          '精剪用你自己火山引擎账号里的 AI MediaKit：剪辑在网页里进行，导出在云端合成，按分钟计费（1080P 约 ¥0.06/分钟），钱付给火山引擎。用到的视频会先上传到你的 TOS 存储桶。',
          'Fine cut uses AI MediaKit on your own Volcengine account: editing happens here, export renders in the cloud and is billed by the minute (about ¥0.06 a minute at 1080p), paid to Volcengine. The clips are uploaded to your TOS bucket first.',
        )}
      </p>
      {FIELDS.map(([field, label, hint, secret]) => (
        <label key={field}>
          <span>{label}</span>
          <input
            type={secret ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            placeholder={hint}
            value={value[field]}
            onChange={event => setValue({ ...value, [field]: event.target.value })}
          />
        </label>
      ))}
      {value.storage && !validStorage(value.storage) && (
        <small role="alert">
          {msg(
            '存储位置写成 tos://桶名 或 tos://桶名/文件夹',
            'Write tos://bucket or tos://bucket/folder',
          )}
        </small>
      )}
      {canRememberKeys() && (
        <label className="fo-fine-cut-remember">
          <input
            type="checkbox"
            checked={remember}
            onChange={event => setRemember(event.target.checked)}
          />
          {msg(
            '在这台电脑上记住（系统钥匙串加密保存）',
            'Remember on this computer (encrypted in the keychain)',
          )}
        </label>
      )}
      {error && <small role="alert">{error}</small>}
      <footer>
        <button type="button" onClick={props.onCancel}>
          {msg('取消', 'Cancel')}
        </button>
        <button type="submit" className="is-primary" disabled={!complete}>
          {msg('保存并打开精剪', 'Save and open')}
        </button>
      </footer>
    </form>
  );
}
