export type ApiLimits = Record<string, { concurrent?: number; daily?: number }>;

/** `name:token,name:token`. A token shorter than 24 characters is too easy to guess and is refused. */
export function readApiTokens(value = ''): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const pair of value.split(',').filter(Boolean)) {
    const [name, token, extra] = pair.split(':').map(part => part.trim());
    if (!name || !token || token.length < 24 || extra !== undefined)
      throw new Error('FRAMEOUT_API_TOKENS 需要写成 名字:令牌，每项只能有一个冒号，令牌至少 24 位');
    if (Object.hasOwn(tokens, token) && tokens[token] !== name)
      throw new Error('FRAMEOUT_API_TOKENS 中同一令牌只能分配给一个调用方');
    tokens[token] = name;
  }
  return tokens;
}

export function readApiLimits(value = ''): ApiLimits {
  if (!value.trim()) return {};
  const invalid = () =>
    new Error('FRAMEOUT_API_LIMITS 需为按调用方配置的 JSON，concurrent 和 daily 必须是非负整数');
  let rules: unknown;
  try {
    rules = JSON.parse(value);
  } catch {
    throw invalid();
  }
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw invalid();
  for (const [name, rule] of Object.entries(rules)) {
    if (!name || name.trim() !== name || !rule || typeof rule !== 'object' || Array.isArray(rule))
      throw invalid();
    const fields = Object.entries(rule);
    if (!fields.length) throw invalid();
    for (const [field, limit] of fields)
      if (
        (field !== 'concurrent' && field !== 'daily') ||
        typeof limit !== 'number' ||
        !Number.isSafeInteger(limit) ||
        limit < 0
      )
        throw invalid();
  }
  return rules as ApiLimits;
}
