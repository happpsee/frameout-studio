import { afterEach, expect, it } from 'vitest';
import { setLocale } from '../../i18n';
import { generationLabel } from './card-label';
import { displayProviderError } from './provider-error-text';

afterEach(() => setLocale('zh-CN'));

it('translates a relay error while retaining provider detail in its original language', () => {
  const original = 'API Key 无效或已过期：供应商请求失败：Bad credentials (request abc-123)';
  setLocale('en');
  expect(displayProviderError(original)).toBe(
    'The API key is invalid or expired: Provider request failed: Bad credentials (request abc-123)',
  );
  expect(displayProviderError('供应商原样返回的文本')).toBe('供应商原样返回的文本');
  setLocale('zh-CN');
  expect(displayProviderError(original)).toBe(original);
});

it('displays older cards in the selected language without changing custom labels', () => {
  setLocale('en');
  expect(generationLabel('AI 生成图片 · 参考 2')).toBe('AI image · References: 2');
  expect(generationLabel('片场手记')).toBe('片场手记');
  setLocale('zh-CN');
  expect(generationLabel('图片生成中')).toBe('图片生成中');
});
