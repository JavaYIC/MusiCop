import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { paletteColors } from '../shared/palette.js';
import type { Thumbnail, WallpaperHost } from './wallpaper-native.js';

const limit = 20_000;
const maxBytes = 64 * 1024 * 1024;
const filePattern = /\.(?:jpe?g|png|bmp)$/i;
export interface ImageEntry extends Thumbnail { file: string; size: number; modified: number }
export interface LibraryProgress { done: number; total: number; skipped: number; cached: number }

export function localPath(file: unknown): file is string {
  return typeof file === 'string' && file.length <= 1024 && /^[a-z]:[\\/][^:\0]+$/i.test(file) &&
    !file.split(/[\\/]/).some(part => part === '..' || part === '.');
}

async function folderExists(folder: string): Promise<boolean> {
  if (!localPath(folder)) return false;
  for (let item = folder; path.dirname(item) !== item; item = path.dirname(item)) {
    const info = await lstat(item).catch(() => undefined);
    if (!info?.isDirectory() || info.isSymbolicLink()) return false;
  }
  return true;
}

export async function saveJson(file: string, data: unknown): Promise<void> {
  const temp = file + '.' + randomUUID() + '.tmp';
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
    await rename(temp, file);
  } finally { await rm(temp, { force: true }).catch(() => {}); }
}

export async function readJson(file: string, bytes = 1024 * 1024): Promise<unknown> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > bytes) throw new Error('Invalid wallpaper file');
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const key = (file: string) => file.toLowerCase();
function cachedEntry(value: unknown): ImageEntry | undefined {
  if (!value || typeof value !== 'object') return;
  const { file, size, modified, colors, width, height } = value as ImageEntry;
  const palette = paletteColors(colors);
  if (!localPath(file) || !Number.isSafeInteger(size) || !Number.isFinite(modified) ||
      !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 20000 || height > 20000 || !palette?.length) return;
  return { file, size, modified, colors: palette, width, height };
}

export async function indexWallpapers(folders: string[], cache: string, host: WallpaperHost, signal: AbortSignal,
                                      onProgress: (progress: LibraryProgress) => void): Promise<ImageEntry[]> {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const folder of folders) {
    signal.throwIfAborted();
    if (seen.has(key(folder)) || !await folderExists(folder)) continue;
    seen.add(key(folder));
    const files = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (file.isFile() && filePattern.test(file.name) && !file.name.includes(':')) paths.push(path.join(folder, file.name));
      if (paths.length > limit) throw new Error('Library too large');
    }
  }
  const progress = { done: 0, total: paths.length, skipped: 0, cached: 0 };
  onProgress({ ...progress });
  const saved = await readJson(cache, 32 * 1024 * 1024).catch(() => undefined) as { version?: number; items?: unknown[] } | undefined;
  const previous = new Map<string, ImageEntry>();
  if (saved?.version === 1 && Array.isArray(saved.items)) {
    for (const raw of saved.items.slice(0, limit)) {
      const item = cachedEntry(raw);
      if (item) previous.set(key(item.file), item);
    }
  }
  const items: ImageEntry[] = [];
  const pending: Pick<ImageEntry, 'file' | 'size' | 'modified'>[] = [];
  for (let i = 0; i < paths.length; i += 48) {
    signal.throwIfAborted();
    const entries = await Promise.all(paths.slice(i, i + 48).map(async file => {
      const info = await lstat(file).catch(() => undefined);
      return info?.isFile() && info.size > 0 && info.size <= maxBytes
        ? { file, size: info.size, modified: Math.trunc(info.mtimeMs) } : undefined;
    }));
    for (const row of entries) {
      if (!row) { progress.skipped++; continue; }
      const hit = previous.get(key(row.file));
      if (hit && hit.modified === row.modified && hit.size === row.size) {
        items.push({ ...hit, file: row.file });
        progress.cached++;
      } else pending.push(row);
    }
  }
  const checkpoint = async () => {
    signal.throwIfAborted();
    await saveJson(cache, { version: 1, items });
  };
  let offset = 0;
  async function analyze(): Promise<void> {
    while (offset < pending.length) {
      signal.throwIfAborted();
      const batch = pending.slice(offset, offset + 32);
      offset += batch.length;
      const result = await host.samples(batch.map(entry => entry.file), signal);
      signal.throwIfAborted();
      result.forEach((value, index) => {
        if (value) items.push({ ...batch[index], ...value });
        else progress.skipped++;
      });
      progress.done = items.length + progress.skipped;
      onProgress({ ...progress });
      if (progress.done % 512 < batch.length) await checkpoint();
    }
  }
  await Promise.all([analyze(), analyze()]);
  if (pending.length || previous.size !== items.length) await checkpoint();
  progress.done = items.length + progress.skipped;
  onProgress({ ...progress });
  return items;
}
