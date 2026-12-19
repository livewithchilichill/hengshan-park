// Node test loader for TypeScript sources inside installed @lwcc tarballs.
// Node's built-in type stripping intentionally excludes node_modules; this
// hook transforms .ts/.mts/.cts modules with the repo's pinned esbuild.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && /\.(?:ts|mts|cts)$/i.test(new URL(url).pathname)) {
      const filename = fileURLToPath(url);
      const result = transformSync(readFileSync(filename, 'utf8'), {
        loader: 'ts',
        format: 'esm',
        target: 'node24',
        sourcefile: filename,
        sourcemap: 'inline',
      });
      return { format: 'module', shortCircuit: true, source: result.code };
    }
    return nextLoad(url, context);
  },
});
