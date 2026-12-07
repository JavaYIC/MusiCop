import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { writeDemos } from './demo-media.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const tsc = require.resolve('typescript/bin/tsc');
const dist = path.join(project, 'dist');

rmSync(dist, { recursive: true, force: true });
for (const config of ['tsconfig.main.json', 'tsconfig.renderer.json']) {
  execFileSync(process.execPath, [tsc, '-p', config], { cwd: project, stdio: 'inherit' });
}

const renderer = path.join(project, 'src', 'renderer');
const rendererDist = path.join(dist, 'renderer');
mkdirSync(rendererDist, { recursive: true });
for (const name of readdirSync(renderer)) {
  if (/\.(css|html)$/.test(name)) copyFileSync(path.join(renderer, name), path.join(rendererDist, name));
}
writeDemos(path.join(dist, 'media'));
copyFileSync(path.join(project, 'assets', 'musicop.ico'), path.join(dist, 'media', 'musicop.ico'));
