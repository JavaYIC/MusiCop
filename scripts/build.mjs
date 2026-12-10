import { copyFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { writeDemos } from './demo-media.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const tsc = require.resolve('typescript/bin/tsc');
const dist = path.join(project, 'dist');
const mobile = process.argv.includes('--ios');

if (!mobile) {
  rmSync(dist, { recursive: true, force: true });
  execFileSync(process.execPath, [tsc, '-p', 'tsconfig.main.json'], { cwd: project, stdio: 'inherit' });
}
await build({
  configFile: path.join(project, 'vite.config.mjs'),
  mode: mobile ? 'ios' : 'production',
});

if (mobile) {
  writeDemos(path.join(project, 'dist-mobile', 'demo'));
} else {
  writeDemos(path.join(dist, 'media'));
  copyFileSync(path.join(project, 'assets', 'musicop.ico'), path.join(dist, 'media', 'musicop.ico'));
}
