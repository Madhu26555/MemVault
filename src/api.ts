import { normalizeContent } from './gate.ts';
import { renderContext, type CoreFactRow, type RecentFactRow } from './toon.ts';
import type { Env } from './types.ts';

const VALID_STATUSES = new Set(['active', 'pending', 'revoked', 'expired']);
const VALID_EXPORT_MODELS = new Set(['claude', 'chatgpt', 'gemini', 'all']);

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function parseId(segment: string): number | null {
  if (!/^\d+$/.test(segment)) return null;
  const n = Number(segment);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function handleApi(
  req: Request,
  env: Env,
  pathname: string,
  rawBody: string,
  nowMs: number
): Promise<Response> {
  if (req.method === 'POST' && pathname === '/api/facts') {
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return json({ error: 'invalid_json' }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid_json' }, 400);
    }

    const packId = body.pack_id;
    const rawContent = body.content;
    const expiresAt = body.expires_at;

    if (typeof packId !== 'string' || typeof rawContent !== 'string') {
      return json({ error: 'invalid_params' }, 400);
    }

    const pack = await env.DB.prepare('SELECT id FROM context_packs WHERE id = ?')
      .bind(packId)
      .first<{ id: string }>();
    if (!pack) {
      return json({ error: 'unknown_pack' }, 400);
    }

    const normalized = normalizeContent(rawContent);
    if (normalized.length < 1 || normalized.length > 300) {
      return json({ error: 'invalid_content' }, 400);
    }

    let validExpiresAt: number | null = null;
    if (expiresAt !== undefined && expiresAt !== null) {
      if (typeof expiresAt !== 'number' || !Number.isInteger(expiresAt) || expiresAt <= nowMs) {
        return json({ error: 'invalid_expires_at' }, 400);
      }
      validExpiresAt = expiresAt;
    }

    const dup = await env.DB.prepare(
      "SELECT id FROM facts WHERE pack_id = ? AND status IN ('active', 'pending') AND lower(content) = lower(?)"
    )
      .bind(packId, normalized)
      .first<{ id: number }>();
    if (dup) {
      return json({ error: 'duplicate_fact' }, 409);
    }

    const res = await env.DB.prepare(
      `INSERT INTO facts (pack_id, status, content, source_type, confidence, expires_at, created_at, activated_at)
       VALUES (?, 'active', ?, 'user_stated', 1.0, ?, ?, ?)`
    )
      .bind(packId, normalized, validExpiresAt, nowMs, nowMs)
      .run();

    const id = res.meta.last_row_id ?? 0;
    await env.DB.prepare(
      "INSERT INTO audit_log (ts, model_id, action, pack_ids, fact_count, est_tokens) VALUES (?, 'owner', 'add_fact', ?, 1, ?)"
    )
      .bind(nowMs, JSON.stringify([packId]), Math.ceil(normalized.length / 4))
      .run();

    return json({ id }, 201);
  }

  if (req.method === 'GET' && pathname === '/api/pending') {
    const res = await env.DB.prepare(
      "SELECT id, pack_id, content, source_model, confidence, created_at FROM facts WHERE status = 'pending' ORDER BY created_at ASC"
    ).all();
    return json({ facts: res.results });
  }

  if (req.method === 'POST' && pathname.startsWith('/api/approve/')) {
    const id = parseId(pathname.slice('/api/approve/'.length));
    if (!id) return json({ error: 'not_found' }, 404);

    const row = await env.DB.prepare(
      "SELECT id, pack_id, content FROM facts WHERE id = ? AND status = 'pending'"
    )
      .bind(id)
      .first<{ id: number; pack_id: string; content: string }>();
    if (!row) return json({ error: 'not_found' }, 404);

    const dup = await env.DB.prepare(
      "SELECT id FROM facts WHERE pack_id = ? AND status = 'active' AND lower(content) = lower(?)"
    )
      .bind(row.pack_id, row.content)
      .first<{ id: number }>();
    if (dup) return json({ error: 'duplicate_active_fact' }, 409);

    await env.DB.batch([
      env.DB.prepare("UPDATE facts SET status = 'active', activated_at = ? WHERE id = ? AND status = 'pending'").bind(
        nowMs,
        id
      ),
      env.DB.prepare(
        "INSERT INTO audit_log (ts, model_id, action, pack_ids, fact_count, est_tokens) VALUES (?, 'owner', 'approve', ?, 1, ?)"
      ).bind(nowMs, JSON.stringify([row.pack_id]), Math.ceil(row.content.length / 4)),
    ]);

    return json({ id, status: 'active' });
  }

  if (req.method === 'POST' && pathname.startsWith('/api/reject/')) {
    const id = parseId(pathname.slice('/api/reject/'.length));
    if (!id) return json({ error: 'not_found' }, 404);

    const row = await env.DB.prepare(
      "SELECT id, pack_id FROM facts WHERE id = ? AND status = 'pending'"
    )
      .bind(id)
      .first<{ id: number; pack_id: string }>();
    if (!row) return json({ error: 'not_found' }, 404);

    await env.DB.batch([
      env.DB.prepare("DELETE FROM facts WHERE id = ? AND status = 'pending'").bind(id),
      env.DB.prepare(
        "INSERT INTO audit_log (ts, model_id, action, pack_ids, fact_count, est_tokens) VALUES (?, 'owner', 'reject', ?, 1, 0)"
      ).bind(nowMs, JSON.stringify([row.pack_id])),
    ]);

    return json({ id, deleted: true });
  }

  if (req.method === 'POST' && pathname.startsWith('/api/revoke/')) {
    const id = parseId(pathname.slice('/api/revoke/'.length));
    if (!id) return json({ error: 'not_found' }, 404);

    const row = await env.DB.prepare(
      "SELECT id, pack_id FROM facts WHERE id = ? AND status = 'active'"
    )
      .bind(id)
      .first<{ id: number; pack_id: string }>();
    if (!row) return json({ error: 'not_found' }, 404);

    await env.DB.batch([
      env.DB.prepare("UPDATE facts SET status = 'revoked' WHERE id = ? AND status = 'active'").bind(id),
      env.DB.prepare(
        "INSERT INTO audit_log (ts, model_id, action, pack_ids, fact_count, est_tokens) VALUES (?, 'owner', 'revoke', ?, 1, 0)"
      ).bind(nowMs, JSON.stringify([row.pack_id])),
    ]);

    return json({ id, status: 'revoked' });
  }

  if (req.method === 'GET' && pathname === '/api/audit') {
    const res = await env.DB.prepare(
      'SELECT id, ts, model_id, action, pack_ids, fact_count, est_tokens FROM audit_log ORDER BY id DESC LIMIT 50'
    ).all();
    return json({ audit: res.results });
  }

  if (req.method === 'GET' && pathname === '/api/stats') {
    const since = nowMs - 7 * 86_400_000;
    const [statusRows, actionRows, getCtxRows, ownerRows] = await Promise.all([
      env.DB.prepare('SELECT status, COUNT(*) AS count FROM facts GROUP BY status').all<{
        status: string;
        count: number;
      }>(),
      env.DB.prepare('SELECT action, COUNT(*) AS count FROM audit_log WHERE ts >= ? GROUP BY action')
        .bind(since)
        .all<{ action: string; count: number }>(),
      env.DB.prepare(
        "SELECT model_id, COUNT(*) AS count FROM audit_log WHERE ts >= ? AND action = 'get_context' GROUP BY model_id"
      )
        .bind(since)
        .all<{ model_id: string; count: number }>(),
      env.DB.prepare(
        "SELECT action, COUNT(*) AS count FROM audit_log WHERE ts >= ? AND model_id = 'owner' AND action IN ('approve', 'reject', 'revoke') GROUP BY action"
      )
        .bind(since)
        .all<{ action: string; count: number }>(),
    ]);

    const factsByStatus: Record<string, number> = { pending: 0, active: 0, revoked: 0, expired: 0 };
    for (const r of statusRows.results) factsByStatus[r.status] = r.count;

    const actions7d: Record<string, number> = {};
    for (const r of actionRows.results) actions7d[r.action] = r.count;

    const getContextByModel7d: Record<string, number> = {};
    for (const r of getCtxRows.results) getContextByModel7d[r.model_id] = r.count;

    const ownerDecisions7d: Record<string, number> = { approve: 0, reject: 0, revoke: 0 };
    for (const r of ownerRows.results) ownerDecisions7d[r.action] = r.count;

    return json({
      facts_by_status: factsByStatus,
      last_7_days: {
        actions: actions7d,
        get_context_by_model: getContextByModel7d,
        owner_decisions: ownerDecisions7d,
      },
    });
  }

  if (req.method === 'GET' && pathname === '/api/facts') {
    const params = new URL(req.url).searchParams;
    const packId = params.get('pack_id');
    const status = params.get('status') ?? 'active';

    if (!VALID_STATUSES.has(status)) {
      return json({ error: 'invalid_status' }, 400);
    }

    if (packId !== null && packId !== '') {
      const pack = await env.DB.prepare('SELECT id FROM context_packs WHERE id = ?')
        .bind(packId)
        .first<{ id: string }>();
      if (!pack) {
        return json({ error: 'unknown_pack' }, 400);
      }
    }

    const conditions = ['status = ?'];
    const bindings: unknown[] = [status];

    if (status === 'active') {
      conditions.push('(expires_at IS NULL OR expires_at > ?)');
      bindings.push(nowMs);
    }
    if (packId !== null && packId !== '') {
      conditions.push('pack_id = ?');
      bindings.push(packId);
    }

    const res = await env.DB.prepare(
      `SELECT id, pack_id, status, content, source_type, source_model, confidence, expires_at, created_at, activated_at
       FROM facts
       WHERE ${conditions.join(' AND ')}
       ORDER BY activated_at DESC, id DESC
       LIMIT 100`
    )
      .bind(...bindings)
      .all();

    return json({ facts: res.results });
  }

  if (req.method === 'GET' && pathname === '/api/export') {
    const model = new URL(req.url).searchParams.get('model') ?? 'all';
    if (!VALID_EXPORT_MODELS.has(model)) {
      return json({ error: 'invalid_model' }, 400);
    }

    let packs: string[] = [];
    if (model === 'all') {
      const allPacks = await env.DB.prepare('SELECT id FROM context_packs ORDER BY id ASC').all<{ id: string }>();
      packs = allPacks.results.map((r) => r.id);
    } else {
      const conn = await env.DB.prepare('SELECT allowed_packs FROM model_connections WHERE model_id = ?')
        .bind(model)
        .first<{ allowed_packs: string }>();
      if (conn) {
        const parsed = JSON.parse(conn.allowed_packs);
        packs = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
      }
    }

    let coreRows: CoreFactRow[] = [];
    if (packs.includes('core')) {
      const res = await env.DB.prepare(
        "SELECT id, content FROM facts WHERE pack_id = 'core' AND status = 'active' AND (expires_at IS NULL OR expires_at > ?) ORDER BY id ASC LIMIT 30"
      )
        .bind(nowMs)
        .all<CoreFactRow>();
      coreRows = res.results;
    }

    const nonCore = packs.filter((p) => p !== 'core');
    let factRows: RecentFactRow[] = [];
    if (nonCore.length > 0) {
      const placeholders = nonCore.map(() => '?').join(', ');
      const res = await env.DB.prepare(
        `SELECT id, pack_id, 0 AS is_new, content
         FROM facts
         WHERE pack_id IN (${placeholders}) AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY activated_at DESC, id DESC
         LIMIT 100`
      )
        .bind(...nonCore, nowMs)
        .all<RecentFactRow>();
      factRows = res.results;
    }

    const text = renderContext(coreRows, factRows);
    const factCount = coreRows.length + factRows.length;
    const estTokens = Math.ceil(text.length / 4);

    return json({ model, packs, fact_count: factCount, est_tokens: estTokens, text });
  }

  return json({ error: 'not_found' }, 404);
}
