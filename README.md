# MemVault Phase 0 (v1.3)

A zero-cost, single-user remote MCP memory server running on one Cloudflare Worker + one Cloudflare D1 database.

## Quickstart

### Fastest (1 command)
```bash
npm install && npm run setup
```
This interactive setup script:
- Logs in to Cloudflare (if needed) and creates/links the `memvault-db` D1 database in `wrangler.toml`.
- Applies the remote D1 migration and generates distinct `OWNER_SECRET` and `CLAUDE_TOKEN` secrets (piped via stdin, never saved to disk).
- Deploys the Worker and prints a copy-paste handoff card for your Claude custom connector.

*(Preview the steps without making changes using `node scripts/setup.mjs --dry-run`.)*

### 1-Click Deploy (optional)
[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Madhu26555/MemVault)

> After 1-click deploy, you still must set `OWNER_SECRET` and `CLAUDE_TOKEN` (distinct 32+ char strings) in **Cloudflare Workers Settings → Variables and Secrets**.

<details>
<summary>Manual setup (advanced)</summary>

1. Install and run local unit tests:
   ```bash
   npm install
   npm run typecheck && npm test
   ```
2. Create the D1 database and paste the returned `database_id` into `wrangler.toml`:
   ```bash
   npx wrangler d1 create memvault-db
   ```
3. Local simulation (not Cloudflare's live service):
   ```bash
   npx wrangler d1 migrations apply memvault-db --local
   npx wrangler dev --local
   # or run: npm run smoke
   ```
4. Apply the migration to your remote D1 database:
   ```bash
   npx wrangler d1 migrations apply memvault-db --remote
   ```
5. Generate distinct secrets (run twice; `OWNER_SECRET` and `CLAUDE_TOKEN` must differ):
   ```bash
   openssl rand -hex 32
   openssl rand -hex 32
   ```
6. Upload secrets and deploy:
   ```bash
   npx wrangler secret put OWNER_SECRET
   npx wrangler secret put CLAUDE_TOKEN
   npx wrangler deploy
   ```

</details>

## Privacy & Security Model

- **Self-hosted in your own Cloudflare account**: data is stored in your D1 database and protected at rest by Cloudflare.
- **Server-enforced per-AI access control**: `claude`, `chatgpt`, and `gemini` each have distinct Bearer tokens and pack allowlists.
- **No auto-activation**: AI-proposed memories stay `pending` and never reach any AI until you explicitly approve them via `/api/approve/:id`.
- **Live audit log**: every `get_context`, `propose_memory`, `search_archive`, and owner action is logged in `audit_log`.
- **Not end-to-end encrypted**: anything an AI reads from MemVault is visible to that AI provider.

## Connector Support

- **Claude Free**: Confirmed to support 1 custom remote MCP connector with static header credentials ([Anthropic Custom Connectors](https://support.claude.com/en/articles/11175166-custom-connectors)).
- **ChatGPT & Gemini**: Verify custom remote MCP and static header support on your own account/tier before adding `CHATGPT_TOKEN` or `GEMINI_TOKEN`.

## Web App & Mobile PWA

Open `https://<your-worker>.workers.dev` on phone or desktop and unlock with `OWNER_SECRET` (kept strictly in JS memory—never persisted to browser storage):
- **Sync**: Copy your live Claude MCP URL or 1-tap export tailored TOON packs for Gemini, ChatGPT, or any AI.
- **Inbox**: 1-tap **Approve** or **Reject** on AI-proposed memories.
- **Vault & Audit**: Add/filter/revoke active facts and inspect the live 7-day ledger.
- **Installable**: Use your browser's **Add to Home Screen** menu to install MemVault as a standalone app.

## Owner API Quick Reference

```bash
BASE="https://memvault.<you>.workers.dev"

# Add an active fact
curl -X POST "$BASE/api/facts" \
  -H "Authorization: Bearer $OWNER_SECRET" \
  -H "content-type: application/json" \
  -d '{"pack_id":"core","content":"Role: student"}'

# List pending AI proposals
curl "$BASE/api/pending" -H "Authorization: Bearer $OWNER_SECRET"

# Approve / reject / revoke by ID
curl -X POST "$BASE/api/approve/2" -H "Authorization: Bearer $OWNER_SECRET"
curl -X POST "$BASE/api/reject/3"  -H "Authorization: Bearer $OWNER_SECRET"
curl -X POST "$BASE/api/revoke/2"  -H "Authorization: Bearer $OWNER_SECRET"

# View audit log & 7-day stats
curl "$BASE/api/audit" -H "Authorization: Bearer $OWNER_SECRET"
curl "$BASE/api/stats" -H "Authorization: Bearer $OWNER_SECRET"
```

## Connect Claude

Add a custom connector pointing to `https://memvault.<you>.workers.dev/mcp` with header:
`Authorization: Bearer <CLAUDE_TOKEN>`

- If you see `403`, run `npx wrangler tail`, read the logged `Origin`, and add it to `ALLOWED_ORIGINS` in `wrangler.toml` or secrets.
- Clients may probe `/.well-known/*`; the `404` response is intentional (this server uses static Bearer tokens, not OAuth).

## Free-Tier Notes & Token Rotation

- **Workers Free Tier**: 100,000 requests/day, 10 ms CPU per request.
- **D1 Free Tier**: 5 GB storage, 5M rows read/day, 100k rows written/day.
- Daily limits reset at `00:00 UTC`. Recheck Cloudflare's pricing page before relying on these limits.
- **Token Rotation**: Run `npx wrangler secret put CLAUDE_TOKEN` (or `OWNER_SECRET`) with a new value and re-paste the header in your connector.

## Phase 0 Blind 10-Task Validation

- **Control arm**: Fresh Claude chat with Claude's built-in memory **disabled** and MemVault off.
- **Treatment arm**: Fresh Claude chat with MemVault connected (15–20 seeded real facts).
- **3-point rubric (scored blind)**:
  1. `+1` Correct stack / project context assumed without re-explaining
  2. `+1` Zero unnecessary clarifying questions about known facts
  3. `+1` Right output style / personal preferences applied
- **Success bar**: MemVault wins on at least **7 of 10** tasks.
- **7-day tracking**: Use `GET /api/stats` to track approved vs. ignored proposals and how often Claude calls `get_context` unprompted.

## Known Unknowns

- Live Claude handshake behavior against your deployed `*.workers.dev` URL.
- ChatGPT and Gemini custom MCP connector/header support on your accounts.
- How reliably models call `get_context` unprompted at the start of a chat.
