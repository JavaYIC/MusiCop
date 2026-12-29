import path from 'node:path';
import { colorPoint } from '../shared/palette-extract.js';
import type { PaletteColor } from '../shared/palette.js';
import type { WallpaperSettings } from '../shared/wallpaper.js';
import type { ImageEntry } from './wallpaper-library.js';
import type { Monitor } from './wallpaper-native.js';

interface Color { l: number; a: number; b: number; weight: number }
const labs = new WeakMap<PaletteColor[], Color[]>();
function points(colors: PaletteColor[]): Color[] {
  const hit = labs.get(colors);
  if (hit) return hit;
  const result = colors.map(({ hex, weight }) => ({ ...colorPoint(hex), weight }));
  labs.set(colors, result);
  return result;
}

function delta(x: Color, y: Color): number {
  return (x.l - y.l) ** 2 + 2 * ((x.a - y.a) ** 2 + (x.b - y.b) ** 2);
}

function coverage(source: Color[], target: Color[]): number {
  let sum = 0;
  for (const point of source) {
    let best = Infinity;
    for (const other of target) best = Math.min(best, delta(point, other) + 0.018 * Math.abs(point.weight - other.weight));
    // Preserve accent colors while keeping large, near-neutral areas important.
    sum += best * (0.8 * point.weight + 0.2 / source.length);
  }
  return sum;
}

export function targets(s: WallpaperSettings, m: Monitor): boolean {
  return s.enabled && (s.target === 'all' || (s.target === 'primary' ? m.primary : !!s.monitors[m.id]?.selected));
}
export function folderFor(s: WallpaperSettings, m: Monitor): string | undefined {
  return s.monitors[m.id]?.folder ?? s.folder;
}

export function chooseImage(colors: PaletteColor[], monitor: Monitor, entries: readonly ImageEntry[],
                            mode: WallpaperSettings['match'], used: Set<string>, variation = 0): string | undefined {
  if (!colors.length) return;
  const target = points(colors);
  const aspect = monitor.width / monitor.height;
  let best = Infinity;
  const candidates: { file: string; score: number }[] = [];
  for (const row of entries) {
    const p = points(row.colors);
    if (!p.length) continue;
    const sizeRatio = Math.min(1, row.width / monitor.width, row.height / monitor.height);
    const crop = 1 - Math.min(aspect * row.height / row.width, row.width / row.height / aspect);
    const tone = delta(target[0], p[0]);
    const difference = mode === 'dominant' ? tone :
      0.24 * tone + 0.4 * coverage(target, p) + 0.36 * coverage(p, target);
    const score = difference + 0.19 * crop ** 2 + 0.022 * (1 - sizeRatio) ** 2 +
      (used.has(row.file.toLowerCase()) ? 2 : 0);
    if (score > best + 0.025 && variation === 0) continue;
    best = Math.min(best, score);
    candidates.push({ file: row.file, score });
  }
  candidates.sort((a, b) => a.score - b.score || a.file.localeCompare(b.file));
  const limit = Math.min(8, candidates.length);
  return candidates[variation % limit]?.file;
}

export function groupByFolder(entries: ImageEntry[]): Map<string, ImageEntry[]> {
  const grouped = new Map<string, ImageEntry[]>();
  for (const row of entries) {
    const dir = path.dirname(row.file).toLowerCase();
    if (!grouped.has(dir)) grouped.set(dir, []);
    grouped.get(dir)!.push(row);
  }
  return grouped;
}
