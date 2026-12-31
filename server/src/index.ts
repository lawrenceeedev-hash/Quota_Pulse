import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from './app.js';

export { createAppServer } from './app.js';
export type { RunningAppContext, ServerOptions } from './app.js';
export { setAdapterFetch } from './adapters/httpClient.js';
export type { AdapterFetchFn } from './adapters/httpClient.js';
export { openDirectoryInVscode } from './services/vscodeLauncher.js';
export type { OpenVscodeResult } from './services/vscodeLauncher.js';

const currentFilename =
  typeof __filename !== 'undefined'
    ? __filename
    : import.meta.url
      ? fileURLToPath(import.meta.url)
      : '';
const currentDirname = currentFilename
  ? path.dirname(currentFilename)
  : process.cwd();

async function main(): Promise<void> {
  const preferredPort = Number(process.env.QUOTA_PORT ?? process.env.PORT ?? 47890);
  const host = '127.0.0.1';
  const projectRoot = path.resolve(currentDirname, '..', '..');
  const appBaseDir = process.env.QUOTA_APP_BASE_DIR ?? projectRoot;
  const dbPath =
    process.env.QUOTA_DB_PATH ?? path.join(appBaseDir, 'data', 'app.db');
  const staticDir =
    process.env.QUOTA_STATIC_DIR ?? path.join(projectRoot, 'web', 'dist');

  const ctx = await createAppServer({ dbPath, staticDir, appBaseDir });
  let address: string;
  try {
    address = await ctx.app.listen({ port: preferredPort, host });
  } catch {
    address = await ctx.app.listen({ port: 0, host });
  }
  console.log(`[quota-server] READY ${address}`);
  console.log(`[quota-server] listening on ${address}`);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await ctx.closeAll();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  if (process.env.QUOTA_EXIT_ON_STDIN_CLOSE === '1') {
    process.stdin.resume();
    process.stdin.on('end', () => void shutdown());
    process.stdin.on('close', () => void shutdown());
  }
}

const isDirectEntry =
  typeof __filename === 'undefined' &&
  currentFilename.length > 0 &&
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(currentFilename);

if (isDirectEntry) {
  main().catch((err) => {
    console.error('[quota-server] failed to start:', err);
    process.exit(1);
  });
}
