// In-tree copy of the development routing helper for @lwcc/hengshan-park-web.
// The Vite config imports this local module so the web workspace has no path
// dependency on the shared dev helper outside the web package.
import type { ProxyOptions } from 'vite';

export const LOCAL_COMMUNITY_ORIGIN = 'http://127.0.0.1:5173';
export function communityDevProxy(targets: { iam?: string; edge?: string; admin?: string } = {}): Record<string, ProxyOptions> {
  const upstreams = { iam: 'http://127.0.0.1:3001', edge: 'http://127.0.0.1:8787', admin: 'http://127.0.0.1:5174', ...targets };
  for (const value of Object.values(upstreams)) {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) throw new Error('Development upstreams must be loopback origins.');
  }
  return {
    '^/admin(?:/|\\?|$)': { target: upstreams.admin, changeOrigin: false, ws: true },
    '^/api/community(?:/|\\?|$)': { target: upstreams.edge, changeOrigin: false },
    '^/api/admin(?:/|\\?|$)': { target: upstreams.edge, changeOrigin: false },
    '^/api(?:/|\\?|$)': { target: upstreams.iam, changeOrigin: false },
  };
}
export function communityDevPlan(args: string[], env: Record<string, string | undefined>, local: Record<string, string> = {}) {
  if (args.some(arg => !['--community', '--open', '--force'].includes(arg))) {
    throw new Error('Integrated development accepts only --open and --force; host, port, base and config are fixed.');
  }
  for (const source of [env, local]) {
    for (const [key, expected] of Object.entries({ PUBLIC_ORIGIN: LOCAL_COMMUNITY_ORIGIN, HOST: '127.0.0.1', PORT: '3001', NODE_ENV: 'development' })) {
      if (source[key] && source[key] !== expected) throw new Error(`Integrated development requires ${key}=${expected}.`);
    }
  }
  return {
    iamEnv: { PUBLIC_ORIGIN: LOCAL_COMMUNITY_ORIGIN, HOST: '127.0.0.1', PORT: '3001', NODE_ENV: 'development' },
    workerArgs: ['--var', `PUBLIC_ORIGIN:${LOCAL_COMMUNITY_ORIGIN}`, '--var', `ADMIN_ORIGIN:${LOCAL_COMMUNITY_ORIGIN}`],
    viteArgs: args.filter(arg => arg !== '--community'),
  };
}
