import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(desktopDir, '..');
const stageDir = path.join(desktopDir, 'app-stage');

const rootPkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const mainEntry = path.join(desktopDir, 'dist', 'main.js');
const preloadEntry = path.join(desktopDir, 'dist', 'preload.cjs');
const webDistDir = path.join(rootDir, 'web', 'dist');

if (!existsSync(mainEntry) || !existsSync(preloadEntry)) {
  throw new Error('Desktop dist files missing. Run `npm run build` first.');
}
if (!existsSync(webDistDir)) {
  throw new Error('Web dist directory missing. Run `npm run build` first.');
}

rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });

await esbuild.build({
  entryPoints: [mainEntry],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: path.join(stageDir, 'main.cjs'),
  external: ['electron'],
  sourcemap: false,
  minify: false,
  logLevel: 'info',
});

cpSync(preloadEntry, path.join(stageDir, 'preload.cjs'));

const stagePkg = {
  name: 'quotapulse',
  productName: 'QuotaPulse',
  version: rootPkg.version ?? '0.1.0',
  description: 'QuotaPulse — AI Subscription Quota Monitor & Task Scheduler',
  author: 'Lawrence-HoRo <lawrenceee.dev@gmail.com>',
  main: 'main.cjs',
};

writeFileSync(
  path.join(stageDir, 'package.json'),
  `${JSON.stringify(stagePkg, null, 2)}\n`,
  'utf8',
);

console.log(`[stage] prepared ${stageDir} (v${stagePkg.version})`);
