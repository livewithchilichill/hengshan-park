// Independent hengshan-park Worker bundle build (esbuild).
// Fails closed on unresolved dependencies or any project-60 API/edge-gateway
// source mixed into the community Worker graph (identity-protocol is allowed).
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = resolve(apiRoot, '..');
const entry = join(apiRoot, 'src/worker.ts');
const outfile = join(apiRoot, 'dist/worker.js');

const result = await build({
  absWorkingDir: repoRoot,
  entryPoints: [entry],
  outfile,
  bundle: true,
  write: false,
  metafile: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser'],
  external: ['cloudflare:*', 'node:*'],
  logLevel: 'silent',
  charset: 'utf8',
});

const outputFile = result.outputFiles.find((file) => file.path === outfile)
  ?? result.outputFiles.find((file) => file.path.endsWith('worker.js'));
if (!outputFile) throw new Error('hengshan-park Worker build produced no bundle');

const inputs = Object.keys(result.metafile.inputs).map((input) => input.replaceAll('\\', '/'));
const forbiddenInputs = inputs.filter((input) => {
  const absolute = resolve(repoRoot, input);
  const relativePath = relative(repoRoot, absolute).replaceAll(sep, '/');
  return relativePath.startsWith('project-60/api/')
    || relativePath.startsWith('others/edge-gateway/')
    || relativePath.includes('/project-60/api/');
});
if (forbiddenInputs.length) {
  throw new Error(`hengshan-park Worker bundle contains reverse-domain source:\n${forbiddenInputs.join('\n')}`);
}

const outputMeta = Object.values(result.metafile.outputs).find((meta) => meta.entryPoint);
const externalImports = (outputMeta?.imports ?? []).map((item) => item.path);
for (const item of outputMeta?.imports ?? []) {
  if (!item.external || !/^(?:node:|cloudflare:)/.test(item.path)) {
    throw new Error(`hengshan-park Worker bundle has an unresolved/external non-platform import: ${item.path}`);
  }
}
const unresolvedWorkspace = [...outputFile.text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](@lwcc\/[^"']+)["']/g)]
  .map((match) => match[1]);
if (unresolvedWorkspace.length) {
  throw new Error(`hengshan-park Worker bundle retains unresolved workspace imports: ${[...new Set(unresolvedWorkspace)].join(', ')}`);
}
if (/@lwcc\/project-60-api|project-60\/api\//.test(outputFile.text)) {
  throw new Error('hengshan-park Worker bundle contains project-60 API code/marker');
}

await mkdir(dirname(outfile), { recursive: true });
await writeFile(outfile, outputFile.text);
console.log(JSON.stringify({
  worker: 'hengshan-park', entry: 'api/src/worker.ts',
  outfile: relative(repoRoot, outfile).replaceAll(sep, '/'),
  bytes: Buffer.byteLength(outputFile.text), inputs: inputs.length,
  reverseDomainInputs: 0, unresolvedDependencies: 0, externalImports,
}));
