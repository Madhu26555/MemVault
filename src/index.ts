import { authenticateMcp, authenticateOwner, hasDuplicateSecrets, isOriginAllowed } from './auth.ts';
import { handleMcp } from './mcp.ts';
import { handleApi } from './api.ts';
import type { Env } from './types.ts';

const MAX_BODY_BYTES = 16384;
const encoder = new TextEncoder();

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-content-type-options', 'nosniff');
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function textResponse(body: string, status: number, extraHeaders?: Record<string, string>): Response {
  return withSecurityHeaders(new Response(body, { status, headers: extraHeaders }));
}

export async function handle(req: Request, env: Env, now: () => number = Date.now): Promise<Response> {
  const nowMs = now();
  const url = new URL(req.url);
  const { pathname } = url;

  const isMcp = pathname === '/mcp';
  const isApi = pathname.startsWith('/api/');

  if (!isMcp && !isApi) {
    return textResponse('Not Found', 404);
  }

  if (isMcp && req.method !== 'POST') {
    return textResponse('Method Not Allowed', 405, { allow: 'POST' });
  }

  if (!isOriginAllowed(req, env)) {
    console.warn('forbidden_origin', req.headers.get('origin'));
    return textResponse('Forbidden', 403);
  }

  if (hasDuplicateSecrets(env)) {
    return textResponse('misconfigured_secrets', 500);
  }

  if (isMcp) {
    const modelId = await authenticateMcp(req, env);
    if (!modelId) {
      return textResponse('Unauthorized', 401);
    }

    const rawBody = await req.text();
    if (encoder.encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return textResponse('Payload Too Large', 413);
    }

    try {
      const parsed = JSON.parse(rawBody);
      if (Array.isArray(parsed)) {
        return textResponse('Batch requests are not supported', 400);
      }
    } catch {
      // Malformed JSON is handled by MCP endpoint as JSON-RPC -32700
    }

    return withSecurityHeaders(await handleMcp(req, env, modelId, rawBody, nowMs));
  }

  const isOwner = await authenticateOwner(req, env);
  if (!isOwner) {
    return textResponse('Unauthorized', 401);
  }

  const rawBody = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
  if (rawBody.length > 0 && encoder.encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return textResponse('Payload Too Large', 413);
  }

  return withSecurityHeaders(await handleApi(req, env, pathname, rawBody, nowMs));
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env);
  },
};
