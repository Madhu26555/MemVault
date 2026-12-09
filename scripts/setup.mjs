import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const PLACEHOLDER_ID = '00000000-0000-0000-0000-000000000000';
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const WIN_SHELL = process.platform === 'win32';

export function isPlaceholderDatabaseId(toml) {
  const m = /database_id\s*=\s*"([^"]*)"/.exec(toml);
  return !m || m[1].trim() === '' || m[1] === PLACEHOLDER_ID;
}

export function patchDatabaseId(toml, uuid) {
  if (!isPlaceholderDatabaseId(toml)) return toml;
  if (!UUID_RE.test(uuid)) throw new Error(`Invalid D1 database UUID: ${uuid}`);
  return toml.replace(/database_id\s*=\s*"[^"]*"/, `database_id = "${uuid}"`);
}

export function generateDistinctSecrets(count, existing = new Set()) {
  const out = [];
  const seen = new Set(existing);
  while (out.length < count) {
    const token = randomBytes(32).toString('hex');
    if (!seen.has(token)) {
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

export function extractWorkersUrl(output) {
  const m = /https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\b/i.exec(output);
  return m ? m[0] : null;
}

export function uploadSecret(name, value, exec = execFileSync) {
  exec(NPX, ['wrangler', 'secret', 'put', name], {
    input: value,
    stdio: ['pipe', 'inherit', 'inherit'],
    encoding: 'utf8',
    shell: WIN_SHELL,
  });
}

function findOrCreateD1(exec = execFileSync) {
  try {
    const raw = exec(NPX, ['wrangler', 'd1', 'list', '--json'], { encoding: 'utf8', shell: WIN_SHELL });
    const list = JSON.parse(raw);
    const found = Array.isArray(list) ? list.find((d) => d?.name === 'memvault-db') : null;
    if (found?.uuid && UUID_RE.test(found.uuid)) return found.uuid;
  } catch {
    // Fall through to create
  }
  const created = exec(NPX, ['wrangler', 'd1', 'create', 'memvault-db'], { encoding: 'utf8', shell: WIN_SHELL });
  const m = UUID_RE.exec(created);
  if (!m) throw new Error('Could not parse database_id from wrangler d1 create output.');
  return m[0];
}

export async function runSetup({
  dryRun = process.argv.includes('--dry-run'),
  tomlPath = resolve('wrangler.toml'),
  exec = execFileSync,
  ask,
} = {}) {
  if (dryRun) {
    console.log('[dry-run] Planned MemVault setup steps:');
    console.log('1. Check Cloudflare auth (`npx wrangler whoami`, or `npx wrangler login`).');
    console.log('2. Ensure D1 database `memvault-db` exists and patch `database_id` in wrangler.toml.');
    console.log('3. Apply remote D1 migrations (`npx wrangler d1 migrations apply memvault-db --remote`).');
    console.log('4. Generate distinct OWNER_SECRET + CLAUDE_TOKEN (and optional ChatGPT/Gemini tokens) via stdin.');
    console.log('5. Deploy Worker (`npx wrangler deploy`) and parse workers.dev URL.');
    console.log('6. Print copy-paste Claude connector handoff card to stdout.');
    return;
  }

  try {
    exec(NPX, ['wrangler', 'whoami'], { stdio: 'ignore', shell: WIN_SHELL });
  } catch {
    exec(NPX, ['wrangler', 'login'], { stdio: 'inherit', shell: WIN_SHELL });
  }

  const toml = readFileSync(tomlPath, 'utf8');
  if (isPlaceholderDatabaseId(toml)) {
    const uuid = findOrCreateD1(exec);
    writeFileSync(tomlPath, patchDatabaseId(toml, uuid), 'utf8');
  }

  exec(NPX, ['wrangler', 'd1', 'migrations', 'apply', 'memvault-db', '--remote'], {
    stdio: 'inherit',
    shell: WIN_SHELL,
  });

  const [ownerSecret, claudeToken] = generateDistinctSecrets(2);
  uploadSecret('OWNER_SECRET', ownerSecret, exec);
  uploadSecret('CLAUDE_TOKEN', claudeToken, exec);

  let extra = 'n';
  if (ask) {
    extra = await ask('Also generate CHATGPT_TOKEN and GEMINI_TOKEN? [y/N] ');
  } else {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      extra = await rl.question('Also generate CHATGPT_TOKEN and GEMINI_TOKEN? [y/N] ');
    } finally {
      rl.close();
    }
  }
  if (/^y(es)?$/i.test(extra.trim())) {
    const [gptToken, gemToken] = generateDistinctSecrets(2, new Set([ownerSecret, claudeToken]));
    uploadSecret('CHATGPT_TOKEN', gptToken, exec);
    uploadSecret('GEMINI_TOKEN', gemToken, exec);
  }

  const deployOut = exec(NPX, ['wrangler', 'deploy'], { encoding: 'utf8', shell: WIN_SHELL });
  process.stdout.write(deployOut);
  const url = extractWorkersUrl(deployOut);
  const hostUrl = url ?? 'https://memvault.<your-subdomain>.workers.dev';

  console.log('\n=== MemVault Handoff Card (save OWNER_SECRET in a password manager; not saved to disk) ===');
  console.log(`Claude Custom Connector URL:    ${hostUrl}/mcp`);
  console.log(`Claude Connector Header:        Authorization: Bearer ${claudeToken}`);
  console.log(`OWNER_SECRET:                   ${ownerSecret}`);
  console.log('\nSeed your first core fact:');
  console.log(
    `curl -X POST "${hostUrl}/api/facts" -H "Authorization: Bearer ${ownerSecret}" -H "Content-Type: application/json" -d '{"pack_id":"core","content":"Role: developer"}'`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSetup().catch((err) => {
    console.error(`Setup failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
