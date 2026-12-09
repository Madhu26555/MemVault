import type { AuthIdentity, Env, ModelId } from './types.ts';

const encoder = new TextEncoder();

const SECRET_KEYS: Array<{ envKey: keyof Env; id: AuthIdentity }> = [
  { envKey: 'OWNER_SECRET', id: 'owner' },
  { envKey: 'CLAUDE_TOKEN', id: 'claude' },
  { envKey: 'CHATGPT_TOKEN', id: 'chatgpt' },
  { envKey: 'GEMINI_TOKEN', id: 'gemini' },
];

export function hasDuplicateSecrets(env: Env): boolean {
  const seen = new Set<string>();
  for (const { envKey } of SECRET_KEYS) {
    const val = env[envKey];
    if (typeof val === 'string' && val.length > 0) {
      if (seen.has(val)) return true;
      seen.add(val);
    }
  }
  return false;
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return new Uint8Array(digest);
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function parseBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export async function authenticateMcp(req: Request, env: Env): Promise<ModelId | null> {
  const token = parseBearerToken(req.headers.get('authorization'));
  if (!token) return null;
  const tokenHash = await sha256Bytes(token);

  let matched: ModelId | null = null;
  for (const { envKey, id } of SECRET_KEYS) {
    if (id === 'owner') continue;
    const secret = env[envKey];
    if (typeof secret !== 'string' || secret.length < 16) continue;
    const secretHash = await sha256Bytes(secret);
    if (timingSafeEqualBytes(tokenHash, secretHash)) {
      matched = id;
    }
  }
  return matched;
}

export async function authenticateOwner(req: Request, env: Env): Promise<boolean> {
  const token = parseBearerToken(req.headers.get('authorization'));
  if (!token) return false;
  const secret = env.OWNER_SECRET;
  if (typeof secret !== 'string' || secret.length < 16) return false;
  const [tokenHash, secretHash] = await Promise.all([sha256Bytes(token), sha256Bytes(secret)]);
  return timingSafeEqualBytes(tokenHash, secretHash);
}

export function isOriginAllowed(req: Request, env: Env): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const selfOrigin = new URL(req.url).origin;
  if (origin === selfOrigin) return true;
  const extra = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return extra.includes(origin);
}
