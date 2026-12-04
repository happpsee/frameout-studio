import { msg } from '../../i18n';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createClient, validateBaseUrl } from '@frameout/shared';
import type { AIConfig, Provider } from '../../types';
import { loadProfiles, providerIds, redact, saveProfile, startingProfile } from './preferences';
import { canRememberKeys, rememberKey, rememberedKey } from './secrets';

/** After a passing test: Ark still needs each model switched on in its console. */
function connectedText(provider: Provider) {
  return provider === 'ark'
    ? msg(
        '连接成功。还需要在火山方舟控制台开通所选模型；开通视频模型要求账户余额不少于 200 元（以方舟规则为准）。',
        'Connected. Enable your chosen models in the Ark console. Ark currently requires an account balance of at least CNY 200 to enable video models; check its current terms.',
      )
    : msg(
        '连接成功。具体模型权限以实际生成为准。',
        'Connected. Model access depends on your account permissions.',
      );
}
/** Remember is on by default; off only when a key in use was kept for this run alone. */
const remembers = (provider: Provider, key: string) => !key || Boolean(rememberedKey(provider));

function persistKeyChoice(draft: AIConfig, remember: boolean) {
  const stored = rememberedKey(draft.provider);
  if (remember && draft.key) {
    if (draft.key !== stored) return rememberKey(draft.provider, draft.key);
  } else if (stored) return rememberKey(draft.provider, null);
}

export interface APISettingsProps {
  open: boolean;
  onClose: () => void;
  config: AIConfig;
  onChange: (config: AIConfig) => void;
  notice?: string;
}

export default function useAPISettings({ open, config, onChange, onClose }: APISettingsProps) {
  const request = useRef<AbortController | null>(null);
  const profiles = useRef(loadProfiles().profiles);
  const previousOpen = useRef(false);
  const [draft, setDraft] = useState(config);
  const [reveal, setReveal] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState({ text: '', kind: '' });
  const [saving, setSaving] = useState(false);
  const keychain = canRememberKeys();
  const [remember, setRemember] = useState(() => remembers(config.provider, config.key));
  function abortTest() {
    request.current?.abort();
    request.current = null;
    setTesting(false);
  }
  useEffect(() => {
    if (open && !previousOpen.current) {
      profiles.current[config.provider] = { ...config };
      setDraft({ ...config });
      setRemember(remembers(config.provider, config.key));
      setReveal(false);
      setStatus({ text: '', kind: '' });
    }
    previousOpen.current = open;
    if (!open) {
      request.current?.abort();
      request.current = null;
      setTesting(false);
    }
  }, [open, config]);
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  function patch<K extends keyof AIConfig>(name: K, value: AIConfig[K]) {
    abortTest();
    setDraft(current => ({ ...current, [name]: value }));
    setStatus({ text: '', kind: '' });
  }
  function switchProvider(provider: Provider) {
    abortTest();
    profiles.current[draft.provider] = { ...draft };
    const next = profiles.current[provider] || startingProfile(provider);
    setDraft({ ...next });
    setRemember(remembers(provider, next.key));
    setStatus({ text: '', kind: '' });
    setReveal(false);
  }
  async function test() {
    const controller = new AbortController();
    abortTest();
    request.current = controller;
    setTesting(true);
    setStatus({
      text: msg('正在验证连接与鉴权…', 'Checking connection and credentials…'),
      kind: '',
    });
    try {
      await createClient(draft).testConnection({ signal: controller.signal });
      if (!controller.signal.aborted)
        setStatus({ text: connectedText(draft.provider), kind: 'success' });
    } catch (error) {
      if (!controller.signal.aborted)
        setStatus({
          text: redact(error instanceof Error ? error.message : error, draft.key),
          kind: 'error',
        });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setTesting(false);
      }
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    try {
      validateBaseUrl(draft.baseUrl);
      if (/\s/.test(draft.key))
        throw new Error(msg('API Key 不能包含空白字符', 'The API key cannot contain whitespace'));
      if (keychain) {
        setSaving(true);
        const write = persistKeyChoice(draft, remember);
        if (write) await write;
      }
      profiles.current[draft.provider] = { ...draft };
      for (const value of Object.values(profiles.current)) if (value) saveProfile(value);
      saveProfile(draft);
      onChange(draft);
      onClose();
    } catch (error) {
      setStatus({
        text: redact(error instanceof Error ? error.message : error, draft.key),
        kind: 'error',
      });
    } finally {
      setSaving(false);
    }
  }

  function clearKeys() {
    abortTest();
    profiles.current = Object.fromEntries(
      Object.entries(profiles.current).map(([id, value]) => [id, { ...value, key: '' }]),
    );
    setDraft(value => ({ ...value, key: '' }));
    onChange({ ...config, key: '' });
    setRemember(false);
    if (keychain)
      void Promise.all(providerIds.filter(rememberedKey).map(id => rememberKey(id, null))).then(
        () =>
          setStatus({
            text: msg(
              '已清除所有密钥，包括本机记住的',
              'All keys cleared, including keys saved on this device',
            ),
            kind: '',
          }),
        () =>
          setStatus({
            text: msg(
              '本机记住的密钥未能清除，请重试',
              'Couldn’t clear the saved keys. Please try again.',
            ),
            kind: 'error',
          }),
      );
    else
      setStatus({ text: msg('已清除本页所有密钥', 'All keys cleared for this session'), kind: '' });
  }
  return {
    draft,
    patch,
    switchProvider,
    reveal,
    setReveal,
    keychain,
    remember,
    setRemember,
    test,
    testing,
    status,
    save,
    saving,
    clearKeys,
  };
}
