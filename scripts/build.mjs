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
  if (process.platform === 'win32') {
    const framework = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
    execFileSync(path.join(framework, 'csc.exe'), [
      '/nologo', '/noconfig', '/target:winexe', '/optimize+', '/platform:x64',
      '/out:' + path.join(dist, 'main', 'mini-frame.exe'),
      path.join(project, 'scripts', 'MiniFrame.cs'),
    ], { cwd: project, windowsHide: true, stdio: 'inherit' });
    execFileSync(path.join(framework, 'csc.exe'), [
      '/nologo', '/noconfig', '/target:winexe', '/optimize+', '/platform:x64',
      '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Web.Extensions.dll', '/reference:System.Xaml.dll',
      '/reference:' + path.join(framework, 'WPF', 'PresentationCore.dll'),
      '/reference:' + path.join(framework, 'WPF', 'WindowsBase.dll'),
      '/out:' + path.join(dist, 'main', 'wallpaper-host.exe'),
      path.join(project, 'scripts', 'WallpaperHost.cs'),
    ], { cwd: project, windowsHide: true, stdio: 'inherit' });
  }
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
