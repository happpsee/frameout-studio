// Remote MCP only exposes the server's own engine API. The desktop agent bridge and the
// local plugin's path-based file tools are deliberately absent here.
import express from 'express';
import { handleMcpRequest } from '@frameout/mcp/http';
import { backend } from './account.ts';
import type { Settings } from './config.ts';
import { PERSONAL_TOKEN_PREFIX } from './people.ts';
import { PUBLIC_API_PATH, callerOf } from './public-api.ts';
import { failure, send, type FetchImpl } from './relay.ts';

export function mcpRoutes(settings: Settings, fetchImpl: FetchImpl) {
  const router = express.Router();
  router.all('/', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const deny = () => {
      res.set('WWW-Authenticate', 'Bearer realm="FRAMEOUT"');
      send(res, failure(401, 'UNAUTHORIZED', '请提供有效的个人 API 令牌'));
    };
    const authorization = req.headers.authorization;
    if (
      !authorization?.startsWith(`Bearer ${PERSONAL_TOKEN_PREFIX}`) ||
      callerOf(settings.apiTokens, authorization)
    )
      return deny();

    // Check every request, including initialization and tools/list. A revoked credential must
    // stop working without waiting for the engine API's short-lived identity cache to expire.
    try {
      const answer = await backend(settings, fetchImpl, 'GET', '/me', { authorization });
      if (answer.status === 401 || answer.status === 403) return deny();
      if (!answer.ok || typeof ((await answer.json()) as { id?: unknown }).id !== 'number')
        throw new Error('Account service unavailable');
    } catch {
      return send(res, failure(503, 'ACCOUNT_UNAVAILABLE', '账号服务暂时不可用'));
    }
    if (req.method !== 'POST') {
      res.set('Allow', 'POST').status(405).end();
      return;
    }
    next();
  });
  router.post('/', express.json({ limit: settings.requestLimit }), async (req, res) => {
    // Never send the caller's token to a Host, forwarded header or URL chosen by a client.
    const { localAddress, localPort, localFamily } = req.socket;
    if (!localAddress || !localPort) throw new Error('Missing HTTP listener');
    const host = localFamily === 'IPv6' ? `[${localAddress}]` : localAddress;
    await handleMcpRequest(req, res, req.body, {
      url: `http://${host}:${localPort}${PUBLIC_API_PATH}`,
      token: req.headers.authorization!.slice('Bearer '.length),
    });
  });
  return router;
}
