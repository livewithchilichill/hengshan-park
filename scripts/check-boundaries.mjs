// Standalone hengshan-park workspace dependency boundary check.
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import postcss from 'postcss';
import { parseSync } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const allowed = {
  '@lwcc/hengshan-park-api': ['@lwcc/contracts', '@lwcc/edge-core', '@lwcc/identity-protocol'],
  '@lwcc/hengshan-park-console': ['@lwcc/contracts', '@lwcc/console-sdk'],
  '@lwcc/hengshan-park-web': ['@lwcc/contracts', '@lwcc/ui'],
};

function* sources(rootDir, dir) {
  for (const entry of readdirSync(join(rootDir, dir), { withFileTypes: true })) {
    const file = posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', 'dist', '.wrangler', '__browser__', '__fixtures__', 'test'].includes(entry.name)) {
        yield* sources(rootDir, file);
      }
    } else if (/\.(?:[cm]?[jt]sx?|css)$/i.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) {
      yield file;
    }
  }
}

function imports(file, text) {
  const specs = new Set();
  if (/\.css$/i.test(file)) {
    postcss.parse(text, { from: file }).walkAtRules(/^import$/i, rule => {
      const match = /^(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s)]+))/i.exec(rule.params);
      if (!match) throw rule.error('Unrecognized CSS import');
      specs.add(match[1] ?? match[2] ?? match[3]);
    });
    return specs;
  }
  const parsed = parseSync(file, text);
  if (parsed.errors.length) throw new Error(`${file}: ${parsed.errors[0].message}`);
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    const source = node.type === 'TSExternalModuleReference' ? node.expression
      : node.type === 'CallExpression' && node.callee.name === 'require' ? node.arguments[0]
        : node.source;
    if (source?.type === 'Literal' && typeof source.value === 'string') specs.add(source.value);
    if (source?.type === 'TemplateLiteral') specs.add(source.quasis[0].value.cooked);
    for (const child of Object.values(node)) if (typeof child === 'object') visit(child);
  }
  visit(parsed.program);
  return specs;
}

function* dependencies(pkg) {
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, version] of Object.entries(pkg[key] ?? {})) {
      yield name;
      if (/^npm:/.test(version)) yield version.slice(4).replace(/(.+)@.*$/, '$1');
      if (/^(?:file:|link:|\.\.?\/)/.test(version)) yield version.replace(/^(?:file|link):/, '');
    }
  }
}

export function checkBoundaries(directory = root) {
  const read = file => readFileSync(join(directory, file), 'utf8');
  const config = JSON.parse(read('package.json'));
  const workspaces = config.workspaces.map(dir => ({ dir, pkg: JSON.parse(read(`${dir}/package.json`)) }));
  const violations = [];
  const checked = {};
  for (const name of Object.keys(allowed)) {
    if (!workspaces.some(({ pkg }) => pkg.name === name)) violations.push(`Missing workspace: ${name}`);
  }
  for (const { dir, pkg } of workspaces) {
    const owner = pkg.name;
    const manifest = `${dir}/package.json`;
    if (!Object.hasOwn(allowed, owner)) {
      violations.push(`${manifest}: missing boundary policy for ${owner}`);
      continue;
    }
    function check(file, spec) {
      const value = spec.replaceAll('\\', '/').replace(/^~/, '').split(/[?#]/)[0];
      const target = value.match(/^@lwcc\/[^/]+/)?.[0];
      if (target) {
        if (!allowed[owner].includes(target)) violations.push(`${file}: ${owner} must not depend on ${target} (${spec})`);
        return;
      }
      const resolved = posix.join(posix.dirname(file), value);
      if ((value.startsWith('.') && !resolved.startsWith(`${dir}/`))
          || /(?:^|\/)(?:@lwcc|project-60|hengshan-park|edge-gateway|packages\/(?:ui|contracts|edge-core|browser-ports))(?:\/|$)/.test(value)) {
        violations.push(`${file}: use an allowed workspace package instead of a direct path (${spec})`);
      }
    }
    for (const spec of dependencies(pkg)) check(manifest, spec);
    checked[owner] = 0;
    for (const file of sources(directory, `${dir}/src`)) {
      checked[owner]++;
      for (const spec of imports(file, read(file))) check(file, spec);
    }
  }
  return { checked, violations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { checked, violations } = checkBoundaries();
  if (violations.length) {
    console.error(`BOUNDARY CHECK FAILED:\n  - ${violations.join('\n  - ')}`);
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ boundaries: 'PASS', manifests: Object.keys(checked).length, checked, violations: 0 }));
  }
}
