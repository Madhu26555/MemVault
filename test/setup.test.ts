import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error - scripts/setup.mjs is plain ESM JS without a .d.ts file
import { extractWorkersUrl, generateDistinctSecrets, patchDatabaseId, uploadSecret } from '../scripts/setup.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = resolve(__dirname, '..');

describe('Setup script helpers', () => {
  it('(1) patches placeholder database_id and leaves configured UUID untouched', () => {
    const placeholderToml = 'database_id = "00000000-0000-0000-0000-000000000000"\n';
    const realUuid = '12345678-1234-4123-8123-123456789abc';
    const patched = patchDatabaseId(placeholderToml, realUuid);
    assert.equal(patched, `database_id = "${realUuid}"\n`);

    const secondUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    assert.equal(patchDatabaseId(patched, secondUuid), patched);
  });

  it('(2) generates 64-char hex secrets with no duplicates', () => {
    const secrets = generateDistinctSecrets(10);
    assert.equal(secrets.length, 10);
    for (const s of secrets) {
      assert.match(s, /^[0-9a-f]{64}$/);
    }
    assert.equal(new Set(secrets).size, 10);
  });

  it('(3) uploads secret via stdin and never passes it in command or args', () => {
    let capturedFile = '';
    let capturedArgs: string[] = [];
    let capturedInput = '';
    const mockExec = (file: string, args: string[], opts: { input?: string }) => {
      capturedFile = file;
      capturedArgs = args;
      capturedInput = opts.input ?? '';
      return '';
    };

    const secret = 'deadbeef'.repeat(8);
    uploadSecret('OWNER_SECRET', secret, mockExec as unknown as typeof execFileSync);
    assert.match(capturedFile, /^npx(\.cmd)?$/);
    assert.deepEqual(capturedArgs, ['wrangler', 'secret', 'put', 'OWNER_SECRET']);
    assert.equal(capturedInput, secret);
    assert.ok(!capturedArgs.includes(secret));
  });

  it('(4) extracts workers.dev URL from wrangler deploy output and handles missing URL', () => {
    const sample = 'Uploaded memvault (1.2 sec)\nPublished memvault (0.3 sec)\n  https://memvault.alice.workers.dev\nCurrent Version ID: abc';
    assert.equal(extractWorkersUrl(sample), 'https://memvault.alice.workers.dev');
    assert.equal(extractWorkersUrl('No URL here'), null);
  });

  it('(5) --dry-run exits 0, leaves wrangler.toml unchanged, and prints planned steps', () => {
    const tomlPath = resolve(WORKER_ROOT, 'wrangler.toml');
    const before = readFileSync(tomlPath, 'utf8');
    const out = execFileSync(process.execPath, [resolve(WORKER_ROOT, 'scripts/setup.mjs'), '--dry-run'], {
      cwd: WORKER_ROOT,
      encoding: 'utf8',
    });
    const after = readFileSync(tomlPath, 'utf8');
    assert.equal(after, before);
    assert.match(out, /\[dry-run\] Planned MemVault setup steps:/);
    assert.match(out, /wrangler deploy/);
  });
});
