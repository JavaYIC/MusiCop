import {
  Contrast, Hct, MaterialDynamicColors, QuantizerCelebi, Score,
  SchemeExpressive, SchemeFidelity, SchemeNeutral, SchemeTonalSpot, SchemeVibrant,
  argbFromHex, argbFromRgb, hexFromArgb, themeFromSourceColor,
} from '@material/material-color-utilities';
import type { MaterialPreferences } from '../../shared/material.js';
import { families, presets, type MaterialPalette } from '../../shared/material-presets.js';

const size = 48;
const schemeTypes = {
  'tonal-spot': SchemeTonalSpot,
  vibrant: SchemeVibrant,
  expressive: SchemeExpressive,
  fidelity: SchemeFidelity,
  neutral: SchemeNeutral,
};

// Reuse the resolved theme primary, including the user's fixed colors. No second
// artwork request or quantization is needed when the cover changes.
export function floatingBarColors({ primary, light }: MaterialPalette) {
  const accent = Hct.fromInt(argbFromHex(primary));
  const tint = (tone: number, chroma: number, shift = 0) =>
    Hct.from((accent.hue + shift + 360) % 360, chroma, tone);
  const glow = tint(light ? 77 : 42, 51, 5);
  const start = tint(light ? 81 : 38, 37);
  const middle = tint(light ? 85 : 34, 24, -17);
  const end = tint(light ? 82 : 35, 32, -48);
  const ratio = (a: Hct, b: Hct) => Contrast.ratioOfTones(a.tone, b.tone);
  const readable = (color: Hct, minimum: number) =>
    [glow, start, middle, end].every(stop => ratio(stop, color) >= minimum);
  const fit = (tone: number, chroma: number, minimum: number) => {
    for (let t = tone; t >= 0 && t <= 100; t += light ? -1 : 1) {
      const color = tint(t, chroma);
      if (readable(color, minimum)) return color;
    }
    return tint(light ? 0 : 100, 0);
  };
  // A custom primary may blend into the gradient. Correct only local controls.
  const button = readable(accent, 3.1) ? accent : fit(light ? 24 : 85, 54, 3.35);
  const darkInk = tint(6, 6), lightInk = tint(99.8, 2);
  const hex = (color: Hct) => hexFromArgb(color.toInt());
  return {
    glow: hex(glow), start: hex(start), middle: hex(middle), end: hex(end),
    text: light ? hex(tint(13, 10)) : '#fdfdfd',
    muted: hex(fit(light ? 34 : 80, 10, 4.7)),
    accent: hex(button),
    glyph: hex(ratio(button, darkInk) > ratio(button, lightInk) ? darkInk : lightInk),
    shadow: hex(tint(5, 10)),
  };
}

export function sampleMaterialCover(image: HTMLImageElement, { themeFallback = false } = {}): string | undefined {
  if (!image.naturalWidth || !image.naturalHeight) return;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;

  let data: Uint8ClampedArray;
  try {
    context.drawImage(image, 0, 0, size, size);
    data = context.getImageData(0, 0, size, size).data;
  } catch {
    // The cover can still be displayed when the host disallows pixel access.
    return;
  }

  const colors: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 255) colors.push(argbFromRgb(data[i], data[i + 1], data[i + 2]));
  }
  if (!colors.length) return;
  const histogram = QuantizerCelebi.quantize(colors, 128);
  // An opaque cover pixel cannot be transparent. Use zero to signal a neutral cover
  // when the caller has its own theme color instead of Material's default blue.
  const [seed] = Score.score(histogram, themeFallback ? { fallbackColorARGB: 0 } : undefined);
  return seed ? hexFromArgb(seed) : undefined;
}

type DynamicPalette = MaterialPalette & { container: string; text: string };
type Palettes = Readonly<Record<string, DynamicPalette>>;
let last: { color: number; palettes: Palettes } | undefined;

// Auto shares the current system mode's colors with the corresponding light or dark tile.
export function dynamicPalettes(seed: string): Palettes {
  const color = argbFromHex(/^#[\da-f]{6}$/i.test(seed) ? seed : '#6750a4');
  if (last?.color === color) return last.palettes;

  const palettes: Record<string, DynamicPalette> = {};
  const hct = Hct.fromInt(color);
  const base = themeFromSourceColor(color);
  const { neutral } = base.palettes;
  for (const family of families) {
    for (const mode of ['light', 'dark'] as const) {
      const id = `dynamic-${family}-${mode}`;
      const light = mode === 'light';
      if (family === 'default') {
        // Material You Theme's original Default uses inverse-on-surface and two
        // specific neutral tones instead of the newer dynamic surface roles.
        const scheme = base.schemes[mode];
        palettes[id] = {
          light,
          primary: hexFromArgb(scheme.primary),
          container: hexFromArgb(scheme.primaryContainer),
          text: hexFromArgb(scheme.onSurface),
          secondary: hexFromArgb(scheme.secondary),
          background: hexFromArgb(scheme.inverseOnSurface),
          surface: hexFromArgb(Hct.from(neutral.hue, neutral.chroma, light ? 97.5 : 15).toInt()),
        };
      } else {
        const scheme = new schemeTypes[family](hct, !light, 0);
        palettes[id] = {
          light,
          primary: hexFromArgb(MaterialDynamicColors.primary.getArgb(scheme)),
          container: hexFromArgb(MaterialDynamicColors.primaryContainer.getArgb(scheme)),
          text: hexFromArgb(MaterialDynamicColors.onSurface.getArgb(scheme)),
          secondary: hexFromArgb(MaterialDynamicColors.secondary.getArgb(scheme)),
          background: hexFromArgb(MaterialDynamicColors.background.getArgb(scheme)),
          surface: hexFromArgb(MaterialDynamicColors.surfaceContainerLowest.getArgb(scheme)),
        };
      }
    }
  }
  last = { color, palettes };
  return palettes;
}

export function seedFor(options: MaterialPreferences, cover?: string): string {
  return options.source === 'custom' ? options.seed : cover ?? '#6750a4';
}

export function paletteFor(options: MaterialPreferences, cover: string | undefined, dark: boolean): MaterialPalette {
  const id = options.scheme;
  if (id === 'custom') {
    return { ...options, secondary: options.linkSecondary ? options.primary : options.secondary };
  }
  if (Object.hasOwn(presets, id)) return presets[id];
  const key = id.replace(/-auto$/, dark ? '-dark' : '-light');
  return dynamicPalettes(seedFor(options, cover))[key] ?? presets['dark-blue'];
}
