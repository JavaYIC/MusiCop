import { execFile, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { stripHeight, type PalettePlacement } from './palette-layout.js';

function handle(win: BrowserWindow): string {
  const bytes = win.getNativeWindowHandle();
  return bytes.length === 8 ? bytes.readBigUInt64LE().toString() : String(bytes.readUInt32LE());
}

// Keep the normal player's native resize frame and snap support. Only a visible
// Windows mini needs a client-area clip and physical alignment after DIP layout.
export class MiniFrame {
  private helper?: ChildProcess;
  private failed = false;
  private pending?: NodeJS.Immediate;
  private lastPlacement = '';

  constructor(private readonly player: BrowserWindow) {}

  sync(mini: boolean, hud: BrowserWindow | undefined, side: PalettePlacement['side']): void {
    if (process.platform !== 'win32') return;
    if (!mini || this.player.isDestroyed() || !this.player.isVisible() || this.player.isMinimized()) {
      return this.stop();
    }
    if (this.failed) return;
    clearImmediate(this.pending);
    this.pending = setImmediate(() => {
      if (this.player.isDestroyed() || !this.player.isVisible() || this.player.isMinimized()) return;
      try {
        const dock = side !== 'free' && hud && !hud.isDestroyed() && hud.isVisible();
        const message = dock ? side + ' ' + handle(hud) : 'free 0';
        const child = this.helper ?? this.start();
        this.lastPlacement = message + '\n';
        child.stdin?.write(this.lastPlacement);
      } catch { this.fallback(); }
    });
  }

  private start(): ChildProcess {
    // One console-free helper for this mini session. It blocks on stdin between
    // geometry changes and receives only local window IDs and the dock side.
    const child = this.helper = execFile(path.join(__dirname, 'mini-frame.exe'),
      [String(process.pid), handle(this.player), String(stripHeight)], { windowsHide: true });
    const failed = () => { if (this.helper === child) this.fallback(); };
    child.once('error', failed);
    child.once('exit', failed);
    child.stdin?.on('error', failed);
    return child;
  }

  private fallback(): void {
    this.stop();
    this.failed = true;
  }

  stop(): void {
    clearImmediate(this.pending);
    this.failed = false;
    const child = this.helper;
    this.helper = undefined;
    if (!child) return;
    // A native update may already be in flight while the normal window returns.
    // Clear again on exit unless a new mini session has taken ownership.
    const clear = () => {
      if (!this.helper && !this.player.isDestroyed()) this.player.setShape([]);
    };
    child.once('close', () => {
      // An older helper can finish restoring DWM after a fast return to mini.
      if (this.helper) this.helper.stdin?.write(this.lastPlacement);
      else clear();
    });
    child.stdin?.end();
    clear();
  }
}
