import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, realpathSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// A packaged Windows launcher can give its children a private AppData overlay.
// Its apparent userData directory may be correct even when individual files
// are redirected. Check the destination of a fresh write before opening stores.
export function inPackageCache(file: string, local: string): boolean {
  const relative = path.win32.relative(path.win32.join(local, 'Packages'), file);
  return /^[a-z0-9][a-z0-9._-]*\\LocalCache\\Roaming\\MusiCop\\[^\\]+$/i.test(relative);
}

export function redirectedProfile(directory: string, local: string): boolean {
  const probe = path.join(directory, '.profile-check-' + randomUUID() + '.tmp');
  let created = false;
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(probe, '', { flag: 'wx' });
    created = true;
    return inPackageCache(realpathSync.native(probe), local);
  } catch {
    // A read-only profile still needs the usual recovery UI.
    try { return inPackageCache(realpathSync.native(path.join(directory, 'ui-state.json')), local); }
    catch { return false; }
  } finally {
    if (created) {
      try { unlinkSync(probe); } catch { /* Do not prevent startup on a cleanup error. */ }
    }
  }
}

// Limit retries if Explorer itself inherits the overlay. This empty marker is
// used only in the redirected directory, never in the desktop profile.
export function claimDesktopLaunch(directory: string, now = Date.now()): boolean {
  const marker = path.join(directory, '.desktop-launch');
  try {
    writeFileSync(marker, '', { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const prior = lstatSync(marker);
    if (!prior.isFile() || prior.size) throw new Error('Invalid desktop launch marker');
    const elapsed = now - prior.mtimeMs;
    if (elapsed >= 0 && elapsed < 5000) return false;
    utimesSync(marker, new Date(now), new Date(now));
  }
  return true;
}

export function launchFromDesktop(directory: string, onError: () => void, onDone: () => void): void {
  try {
    if (!claimDesktopLaunch(directory)) return onDone();
    const windows = process.env.SystemRoot;
    if (!windows || !path.isAbsolute(windows)) return onError();
    // Only launch this installed binary. No shell, external URLs or forwarded arguments.
    const child = spawn(path.join(windows, 'explorer.exe'), [process.execPath], {
      stdio: 'ignore', windowsHide: true,
    });
    // Creating an Explorer process does not mean it has delivered the open
    // request yet. Keep the launcher alive through the desktop handoff.
    const timeout = setTimeout(() => {
      child.unref();
      onDone();
    }, 4500);
    child.once('error', () => {
      clearTimeout(timeout);
      onError();
    });
    child.once('exit', () => {
      clearTimeout(timeout);
      onDone();
    });
  } catch {
    onError();
  }
}
