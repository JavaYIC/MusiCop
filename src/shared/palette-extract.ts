import type { PaletteColor } from './palette.js';

interface Lab {
  l: number;
  a: number;
  b: number;
}

interface Swatch extends Lab {
  mass: number;
}

const linear = Array.from({ length: 256 }, (_, i) => {
  const u = i / 255;
  return u <= .04045 ? u / 12.92 : ((u + .055) / 1.055) ** 2.4;
});

// Standard D65 sRGB ↔ OKLab. Distances should describe visible changes,
// including brightness differences between nearly neutral colors.
function point(red: number, green: number, blue: number, mass: number): Swatch {
  const r = linear[red], g = linear[green], b = linear[blue];
  const x = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  const y = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  const z = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return {
    l: .2104542553 * x + .793617785 * y - .0040720468 * z,
    a: 1.9779984951 * x - 2.428592205 * y + .4505937099 * z,
    b: .0259040371 * x + .7827717662 * y - .808675766 * z,
    mass,
  };
}

export function colorPoint(hex: string): Lab {
  return point(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5), 16), 1);
}

function channel(value: number): string {
  const bounded = Math.min(1, Math.max(0, value));
  const u = bounded <= .0031308 ? bounded * 12.92 : 1.055 * bounded ** (1 / 2.4) - .055;
  return Math.round(255 * u).toString(16).padStart(2, '0').toUpperCase();
}

function hex({ l, a, b }: Lab): string {
  const x = (l + .3963377774 * a + .2158037573 * b) ** 3;
  const y = (l - .1055613458 * a - .0638541728 * b) ** 3;
  const z = (l - .0894841775 * a - 1.291485548 * b) ** 3;
  return '#' + channel(4.0767416621 * x - 3.3077115913 * y + .2309699292 * z) +
    channel(-1.2684380046 * x + 2.6097574011 * y - .3413193965 * z) +
    channel(-.0041960863 * x - .7034186147 * y + 1.707614701 * z);
}

function distance(x: Lab, y: Lab): number {
  return (x.l - y.l) ** 2 + (x.a - y.a) ** 2 + (x.b - y.b) ** 2;
}

function accumulate(sum: Swatch, pixel: Swatch): void {
  sum.mass += pixel.mass;
  const f = pixel.mass / sum.mass;
  sum.l += (pixel.l - sum.l) * f;
  sum.a += (pixel.a - sum.a) * f;
  sum.b += (pixel.b - sum.b) * f;
}

function blank(): Swatch { return { l: 0, a: 0, b: 0, mass: 0 }; }

// Seed from a coarse color histogram. Weight cells, not individual pixels,
// so a small patch of bright paint can outrank an isolated noisy pixel.
function seeds(samples: Swatch[]): Swatch[] {
  const cells = new Map<number, Swatch>();
  for (const pixel of samples) {
    const key = Math.floor(pixel.l * 12) * 1024 + Math.round(pixel.a * 16) * 32 + Math.round(pixel.b * 16);
    let cell = cells.get(key);
    if (!cell) cells.set(key, cell = blank());
    accumulate(cell, pixel);
  }
  const chosen: Swatch[] = [];
  while (chosen.length < 5) {
    let best: Swatch | undefined;
    let score = 0;
    for (const cell of cells.values()) {
      let gap = Infinity;
      for (const center of chosen) gap = Math.min(gap, distance(center, cell));
      if (gap < .028 ** 2) continue;
      // Prefer the largest patch first, then favor separation over area so
      // several similar shades do not crowd out a different color.
      const value = chosen.length ? gap * cell.mass ** .25 : cell.mass;
      if (value > score) { best = cell; score = value; }
    }
    if (!best) break;
    chosen.push(best);
  }
  return chosen;
}

function fit(samples: Swatch[], centers: Swatch[]): Swatch[] {
  for (let pass = 0; pass < 12; pass++) {
    const sums = centers.map(blank);
    for (const pixel of samples) {
      let nearest = 0;
      let gap = Infinity;
      for (let i = 0; i < centers.length; i++) {
        const d = distance(centers[i], pixel);
        if (d < gap) { nearest = i; gap = d; }
      }
      accumulate(sums[nearest], pixel);
    }
    const stable = sums.every((sum, i) => sum.mass && distance(sum, centers[i]) < 1e-8);
    centers = sums.filter(sum => sum.mass);
    if (stable) break;
  }
  return centers.sort((x, y) => y.mass - x.mass);
}

export function extractCoverColors(rgba: Uint8ClampedArray): PaletteColor[] {
  const samples: Swatch[] = [];
  let total = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const alpha = rgba[i + 3];
    if (alpha < 32) continue;
    total += alpha;
    samples.push(point(rgba[i], rgba[i + 1], rgba[i + 2], alpha));
  }
  if (!total) return [];
  let centers = fit(samples, seeds(samples));
  // Keep distinct chromatic accents above 1%, even on a background of
  // similar lightness. Fold small shading variations into a larger color.
  const retained: Swatch[] = [];
  for (const c of centers) {
    if (retained.some(other => distance(c, other) < .055 ** 2)) continue;
    const accent = c.mass > total * .01 && Math.hypot(c.a, c.b) >= .06 &&
      retained.every(other => Math.hypot(c.a - other.a, c.b - other.b) >= .065);
    if (c.mass >= total * .04 || accent) retained.push(c);
  }
  if (retained.length !== centers.length) centers = fit(samples, retained);
  const weights = new Map<string, number>();
  for (const center of centers) {
    const key = hex(center);
    weights.set(key, (weights.get(key) ?? 0) + center.mass);
  }
  return Array.from(weights, ([hex, mass]) => ({ hex, weight: mass / total }))
    .sort((a, b) => b.weight - a.weight);
}
