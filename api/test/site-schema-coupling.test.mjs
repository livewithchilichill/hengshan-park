import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const srcRoot = fileURLToPath(new URL('../src', import.meta.url));

function sourceFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(path));
    else if (entry.name.endsWith('.ts')) found.push(path);
  }
  return found;
}

const token = name => new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`);

// Identity-owned schema/helpers that must not reappear in first-station API
// production code. Mirrors the hengshan rules of check-schema-coupling.mjs.
const forbidden = [
  token('community_authz_epoch'),
  token('community_user_controls'),
  token('community_capability_grants'),
  token('community_grant_scopes'),
  token('community_step_up_bindings'),
  token('community_step_up_consumptions'),
  token('community_admin_key_registry'),
  token('readAuthorization'),
  token('requirePrivateActor'),
  token('AUTHORIZATION_GUARDS'),
  token('FOUNDATION_READY_SQL'),
  token('STEP_UP_WRITER_READY_SQL'),
  token('stepUpConsumptionStatement'),
  token('createStepUpRepository'),
];

test('hengshan-park API production source has no legacy project-60 schema or helper tokens', () => {
  const hits = [];
  for (const file of sourceFiles(srcRoot)) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const pattern of forbidden) {
        if (pattern.test(line)) hits.push(`${file.replace(srcRoot, 'src')}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(hits, []);
});

test('hengshan-park API production source has zero project-60 imports', () => {
  const badImports = [];
  for (const file of sourceFiles(srcRoot)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/(?:from|import|require)\s*\(?\s*['"](@lwcc\/project-60-api(?:\/[^'"]*)?)['"]/g)) {
      badImports.push(`${file.replace(srcRoot, 'src')}: ${match[1]}`);
    }
  }
  assert.deepEqual(badImports, []);
});

test('hengshan-park API production source imports only the versioned identity protocol for auth middleware', () => {
  const sources = new Map();
  for (const file of sourceFiles(srcRoot)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/from\s+'(@lwcc\/identity-protocol\/[^']+)'/g)) {
      if (match[1] === '@lwcc/identity-protocol/authz' || match[1] === '@lwcc/identity-protocol/step-up') {
        sources.set(match[1], (sources.get(match[1]) ?? 0) + 1);
      }
    }
  }
  assert.ok(sources.get('@lwcc/identity-protocol/authz') > 0);
  assert.ok(sources.get('@lwcc/identity-protocol/step-up') > 0);
});
