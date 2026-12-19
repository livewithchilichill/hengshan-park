// Standalone hengshan-park schema coupling gate: first-station production
// source must not read or write identity-owned schema or helpers.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const skipDirs = new Set(['node_modules', 'dist', 'coverage', 'test', '__fixtures__', '__browser__', '.wrangler', 'tmp', '.vitest']);
const extensions = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.sql', '.css']);
const token = name => new RegExp(`(?<![\\w$])${name}(?![\\w$])`, 'i');
const rules = [
  ['FROM user', /(?<![\w$])from\s+user(?![\w$])/i],
  ['JOIN session', /(?<![\w$])join\s+session(?![\w$])/i],
  ['passkey', token('passkey')],
  ['community_user_controls', token('community_user_controls')],
  ['community_authz_epoch', token('community_authz_epoch')],
  ['community_capability_grants', token('community_capability_grants')],
  ['community_grant_scopes', token('community_grant_scopes')],
  ['community_step_up_bindings', token('community_step_up_bindings')],
  ['community_step_up_consumptions', token('community_step_up_consumptions')],
  ['sites', token('sites')],
  ['site_membership', token('site_membership')],
  ['readAuthorization', token('readAuthorization')],
  ['AUTHORIZATION_GUARDS', token('AUTHORIZATION_GUARDS')],
  ['FOUNDATION_READY_SQL', token('FOUNDATION_READY_SQL')],
  ['STEP_UP_WRITER_READY_SQL', token('STEP_UP_WRITER_READY_SQL')],
  ['stepUpConsumptionStatement', token('stepUpConsumptionStatement')],
  ['others/scripts', /\.\.\/\.\.\/others\/scripts\//],
];
const roots = ['web', 'api', 'console'];

function* files(directory, dir) {
  if (!existsSync(join(directory, dir))) return;
  for (const entry of readdirSync(join(directory, dir), { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name)) yield* files(directory, file);
    } else if (extensions.has(entry.name.slice(entry.name.lastIndexOf('.'))) && !/\.(?:test|spec)\./.test(entry.name)) {
      yield file;
    }
  }
}

export function scanSchemaCoupling(directory = root) {
  const hits = [];
  for (const dir of roots) {
    for (const file of files(directory, dir)) {
      const lines = readFileSync(join(directory, file), 'utf8').split(/\r?\n/);
      lines.forEach((text, index) => {
        for (const [rule, pattern] of rules) {
          if (pattern.test(text)) hits.push({ file, line: index + 1, rule });
        }
      });
    }
  }
  return hits;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hits = scanSchemaCoupling();
  if (hits.length) {
    console.error(`SCHEMA COUPLING CHECK FAILED:\n  - ${hits.map(h => `${h.file}:${h.line} ${h.rule}`).join('\n  - ')}`);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ coupling: 'PASS', hits: 0, violations: 0 }));
  }
}
