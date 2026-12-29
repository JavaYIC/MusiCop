import { execFile } from 'node:child_process';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { extractCoverColors } from '../shared/palette-extract.js';
import type { PaletteColor } from '../shared/palette.js';

export interface Monitor {
  id: string;
  primary: boolean;
  width: number;
  height: number;
  x: number;
  y: number;
  current: string;
  available: boolean;
  outcome: '' | 'set' | 'changed' | 'blocked' | 'failed';
}
export interface DesktopSnapshot { screens: Monitor[]; blocked: string }
export interface WallpaperChange { id: string; expected: string; file: string }
export interface Thumbnail { width: number; height: number; colors: PaletteColor[] }
export interface WallpaperHost {
  desktop(updates?: WallpaperChange[]): Promise<DesktopSnapshot>;
  samples(files: string[], signal: AbortSignal): Promise<(Thumbnail | undefined)[]>;
}

function call(request: object, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Unsupported desktop'));
    const child = execFile(path.join(__dirname, 'wallpaper-host.exe'), [], {
      encoding: 'buffer', windowsHide: true, signal, timeout: 45_000, maxBuffer: 1024 * 1024,
    }, (error, data) => error ? reject(new Error('Desktop helper unavailable')) : resolve(data));
    child.stdin?.on('error', () => { /* execFile reports failed requests. */ });
    child.stdin?.end(JSON.stringify(request));
  });
}

export const nativeWallpapers: WallpaperHost = {
  async desktop(updates) {
    const output = await call({ action: 'desktop', updates });
    const result: DesktopSnapshot = JSON.parse(output.toString('utf8'));
    if (!Array.isArray(result.screens) || typeof result.blocked !== 'string' ||
        result.screens.some(m => !/^[0-9A-F]{24}$/.test(m.id) || typeof m.current !== 'string' ||
          !(m.width > 0 && m.height > 0))) throw new Error('Invalid display information');
    return result;
  },
  async samples(files, signal) {
    const pixels = 36 * 36 * 4;
    const data = await call({ action: 'sample', paths: files }, signal);
    if (data.length !== files.length * (pixels + 8)) throw new Error('Incomplete color analysis');
    const samples: (Thumbnail | undefined)[] = [];
    for (let i = 0; i < files.length; i++) {
      signal.throwIfAborted();
      const start = (pixels + 8) * i;
      const width = data.readInt32LE(start), height = data.readInt32LE(start + 4);
      if (!width || !height) { samples.push(undefined); continue; }
      const bytes = new Uint8ClampedArray(data.buffer, data.byteOffset + start + 8, pixels);
      const colors = extractCoverColors(bytes);
      samples.push(colors.length ? { width, height, colors } : undefined);
      // Yield between pictures so a large library cannot monopolize player IPC.
      await setImmediate();
    }
    return samples;
  },
};
