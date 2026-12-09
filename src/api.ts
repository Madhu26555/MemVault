import { normalizeContent } from './gate.ts';
import type { Env } from './types.ts';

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

  return json({ error: 'not_found' }, 404);
}
