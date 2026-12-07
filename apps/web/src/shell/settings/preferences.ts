import { msg } from '../../i18n';
import { PROVIDER_IDS, PROVIDERS } from '@frameout/shared';
import type { AIConfig, Provider } from '../../types';
import { preferenceOnly } from '../../core/project/project';
import { rememberedKey } from './secrets';
import {
  PREFERENCES_KEY,
  readStoredValue,
  writeStoredValue,
} from '../../core/project/desktop-storage';
export { PREFERENCES_KEY } from '../../core/project/desktop-storage';
/**
 * 阿里云百炼, 可灵, 海螺, Vidu and the operator's video services are chosen for videos, DeepSeek
 * for the director, not as the main provider.
 */
export const providerIds: readonly Provider[] = PROVIDER_IDS.filter(
  id => !['dashscope', 'deepseek', 'kling', 'minimax', 'vidu', 'manifest'].includes(id),
);
/**
 * Default for a new profile. Ark supports image and video generation. Saved choices take precedence.
 */
const DEFAULT_PROVIDER: Provider = 'ark';
export function defaults(provider: Provider = DEFAULT_PROVIDER): AIConfig {
  const preset = PROVIDERS[provider];
  return {
    provider,
    baseUrl: preset.baseUrl,
    key: '',
    imageModel: preset.defaultImageModel,
    videoModel: preset.defaultVideoModel,
    imageSize: preset.imageSizes[0],
    duration: Number(preset.videoDurations[0]) || 5,
    videoRatio: '16:9',
    resolution: '720p',
    transport: provider === 'compatible' ? 'direct' : 'proxy',
  };
}
export function loadProfiles(): {
  active: Provider;
  profiles: Partial<Record<Provider, AIConfig>>;
} {
  try {
    const saved = JSON.parse(readStoredValue(PREFERENCES_KEY) || 'null');
    if (!saved || saved.version !== 1) return { active: DEFAULT_PROVIDER, profiles: {} };
    const profiles: Partial<Record<Provider, AIConfig>> = {};
    for (const id of providerIds)
      if (saved.profiles?.[id])
        profiles[id] = {
          ...defaults(id),
          ...preferenceOnly(saved.profiles[id]),
          provider: id,
          key: rememberedKey(id),
        };
    const active = providerIds.includes(saved.active)
      ? saved.active
      : (providerIds.find(id => profiles[id]) ?? DEFAULT_PROVIDER);
    return { active, profiles };
  } catch {
    return { active: DEFAULT_PROVIDER, profiles: {} };
  }
}
export function saveProfile(config: AIConfig) {
  const saved = loadProfiles();
  const profiles = { ...saved.profiles, [config.provider]: config };
  const safe = Object.fromEntries(
    providerIds.filter(id => profiles[id]).map(id => [id, preferenceOnly(profiles[id]!)]),
  );
  try {
    void writeStoredValue(
      PREFERENCES_KEY,
      JSON.stringify({ version: 1, active: config.provider, profiles: safe }),
    )?.catch(() => {});
  } catch {
    /* Preferences are optional. */
  }
}
/** Factory defaults plus any key the user chose to remember on this computer. */
export const startingProfile = (provider: Provider): AIConfig => ({
  ...defaults(provider),
  key: rememberedKey(provider),
});
export function initialConfig(): AIConfig {
  const { active, profiles } = loadProfiles();
  return profiles[active] || startingProfile(active);
}
export function redact(value: unknown, key = '') {
  return String(
    value ||
      msg('请求失败，请检查配置后重试', 'Request failed. Check your settings and try again.'),
  )
    .split(key || '\u0000')
    .join(msg('[已隐藏]', '[redacted]'))
    .replace(/Bearer\s+[^\s,;"<>]+/gi, msg('Bearer [已隐藏]', 'Bearer [redacted]'))
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, msg('[已隐藏]', '[redacted]'))
    .slice(0, 400);
}
