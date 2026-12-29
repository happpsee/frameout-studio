// Pieces of 配音 that several screens use: the 豆包语音 key field, and a voice picker with a button
// that plays a sample.
import { voiceFen } from '@frameout/shared';
import { formatYuan } from '../generation/pricing';
import { useVoicePayment } from './useVoicePayment';
import { useState } from 'react';
import { msg } from '../../i18n';
import { canRememberKeys } from '../../shell/settings/secrets';
import { attempt, updateAsset, type WorldAsset } from '../world/world-library';
import { groupLabel, playSample, saveVoiceKey, voiceKey, VOICES, type VoiceGroup } from './voices';
import './voice.css';

const CONSOLE = 'https://console.volcengine.com/speech/new';

/** Where the user puts their 豆包语音 key. Saved at once; `onSaved` hears of it. */
export function VoiceKeyField({ onSaved }: { onSaved?: () => void }) {
  const [key, setKey] = useState(voiceKey);
  const [remember, setRemember] = useState(true);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const saving = status === 'saving';
  const disabled = saving || (status !== 'failed' && !key.trim() && !voiceKey());
  const save = () => {
    if (disabled) return;
    setStatus('saving');
    void saveVoiceKey(key, remember).then(
      () => {
        setStatus('saved');
        onSaved?.();
      },
      () => setStatus('failed'),
    );
  };
  return (
    <div
      className="fo-voice-key"
      onKeyDown={event => {
        // Inside the settings form, Enter saves this key rather than the whole form.
        if (event.key === 'Enter') {
          event.preventDefault();
          save();
        }
      }}
    >
      <label>
        <span>
          {msg('豆包语音 API Key', 'Doubao Voice API key')}{' '}
          <a href={CONSOLE} target="_blank" rel="noreferrer">
            {msg('去火山引擎创建', 'Create one')}
          </a>
        </span>
        <input
          type="password"
          autoComplete="off"
          value={key}
          disabled={saving}
          onChange={event => {
            setKey(event.target.value);
            setStatus('idle');
          }}
        />
      </label>
      {canRememberKeys() && (
        <label className="fo-voice-remember">
          <input
            type="checkbox"
            checked={remember}
            disabled={saving}
            onChange={e => {
              setRemember(e.target.checked);
              setStatus('idle');
            }}
          />
          {msg('在这台电脑上记住', 'Remember on this computer')}
        </label>
      )}
      <button type="button" disabled={disabled} onClick={save}>
        {status === 'failed'
          ? msg('重试', 'Retry')
          : status === 'saved'
            ? msg('已保存', 'Saved')
            : msg('保存', 'Save')}
      </button>
      {status === 'failed' && (
        <small role="alert">
          {msg(
            '未能更新本机保存的配音密钥，请重试。',
            'Could not update the saved voice key. Try again.',
          )}
        </small>
      )}
    </div>
  );
}

/** 配音 in API 设置: the key, and what it is for. */
export function VoiceSection() {
  return (
    <section className="fo-voice-section" aria-labelledby="fo-voice-heading">
      <strong id="fo-voice-heading">{msg('配音', 'Voices')}</strong>
      <span>
        {msg(
          '在火山引擎开通豆包语音合成 3.0，再填入 API Key。3.0 每万字符约 1.5 元，一个汉字计两个字符。旧项目可继续使用已开通的 2.0 音色。',
          'Enable Doubao Speech Synthesis 3.0 in Volcengine, then add your API key. About ¥1.50 per 10,000 characters. Each Han character counts twice. Existing projects can still use enabled 2.0 voices.',
        )}
      </span>
      <VoiceKeyField />
    </section>
  );
}

const GROUPS: VoiceGroup[] = ['narrator', 'male', 'female', 'other'];

/** A voice to choose, and a button that plays `sample` in it. */
export function VoicePicker(props: {
  label: string;
  value: string;
  sample: string;
  onChange: (voice: string) => void;
  /** Offer “none” as a choice, with this text. */
  none?: string;
  disabled?: boolean;
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState('');
  const { account, markup, problem, teamBilling } = useVoicePayment();
  const play = () => {
    setState('loading');
    playSample(props.value, props.sample, markup, teamBilling).then(
      () => setState('idle'),
      (caught: unknown) => {
        setState('error');
        setError(caught instanceof Error ? caught.message : String(caught));
      },
    );
  };
  return (
    <span className="fo-voice-picker">
      <select
        disabled={props.disabled || state === 'loading'}
        aria-label={props.label}
        value={props.value}
        onChange={event => {
          setState('idle');
          props.onChange(event.target.value);
        }}
      >
        {props.none !== undefined && <option value="">{props.none}</option>}
        {GROUPS.map(group => (
          <optgroup key={group} label={groupLabel(group)}>
            {VOICES.filter(voice => voice.group === group).map(voice => (
              <option key={voice.id} value={voice.id}>
                {voice.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <button
        type="button"
        disabled={!props.value || props.disabled || (account && !markup) || state === 'loading'}
        title={state === 'error' ? error : problem || undefined}
        onClick={play}
      >
        {state === 'loading' ? msg('合成中…', 'Loading…') : msg('试听', 'Play')}
        {markup &&
          props.value &&
          ' ' + formatYuan(voiceFen(props.sample, props.value, markup) / 100)}
      </button>
      {state === 'error' && <small role="alert">{error}</small>}
    </span>
  );
}

/** A character's voice on its world page: kept with it, the same in every shot and episode. */
export function CharacterVoice({ asset }: { asset: WorldAsset }) {
  return (
    <div className="fo-world-field">
      <span>
        {msg('声音（配音时用，每个镜头、每一集都一样）', 'Voice (the same in every shot)')}
      </span>
      <VoicePicker
        label={msg(`${asset.name}的声音`, `${asset.name}’s voice`)}
        value={asset.voice ?? ''}
        sample={msg(`我是${asset.name}。`, `I am ${asset.name}.`)}
        none={msg('还没选', 'Not chosen')}
        onChange={voice => attempt(updateAsset(asset.id, { voice }))}
      />
    </div>
  );
}
