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
  const port = Number(process.env.PORT ?? 47890);
  const host = '127.0.0.1';
  const projectRoot = path.resolve(currentDirname, '..', '..');
  const dbPath =
    process.env.QUOTA_DB_PATH ?? path.join(projectRoot, 'data', 'app.db');
  const staticDir =
    process.env.QUOTA_STATIC_DIR ?? path.join(projectRoot, 'web', 'dist');

  const ctx = await createAppServer({ dbPath, staticDir });
  await ctx.app.listen({ port, host });
  console.log(`[quota-server] listening on http://${host}:${port}`);

  const shutdown = async () => {
    await ctx.closeAll();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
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
