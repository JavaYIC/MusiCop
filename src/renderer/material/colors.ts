import {
  Contrast, Hct, MaterialDynamicColors,
  SchemeExpressive, SchemeFidelity, SchemeMonochrome, SchemeNeutral, SchemeTonalSpot, SchemeVibrant,
  argbFromHex, hexFromArgb, themeFromSourceColor,
} from '@material/material-color-utilities';
import type { MaterialPreferences } from '../../shared/material.js';
import { families, presets, type MaterialPalette } from '../../shared/material-presets.js';
import { hasCoverHue } from '../palette/theme.js';

export type ResolvedPalette = MaterialPalette & { monochrome?: boolean };

const schemeTypes = {
  'tonal-spot': SchemeTonalSpot,
  vibrant: SchemeVibrant,
  expressive: SchemeExpressive,
  fidelity: SchemeFidelity,
  neutral: SchemeNeutral,
};

// Reuse the resolved theme primary, including the user's fixed colors. No second
// artwork request or quantization is needed when the cover changes.
export function floatingBarColors({ primary, light, monochrome }: ResolvedPalette) {
  const accent = Hct.fromInt(argbFromHex(primary));
  const tint = (tone: number, chroma: number, shift = 0) =>
    Hct.from((accent.hue + shift + 360) % 360, monochrome ? 0 : chroma, tone);
  const start = tint(light ? 86 : 22, 25, -43);
  const middle = tint(light ? 92 : 24, 14, 16);
  const end = tint(light ? 84 : 30, 34, -82);
  const playedStart = tint(light ? 76 : 38, 42, -47);
  const playedMiddle = tint(light ? 80 : 41, 52, 4);
  const playedEnd = tint(light ? 77 : 41, 38, 30);
  // The playhead can move under any label or control.
  const backgrounds = [start, middle, end, playedStart, playedMiddle, playedEnd];
  const ratio = (a: Hct, b: Hct) => Contrast.ratioOfTones(a.tone, b.tone);
  const readable = (color: Hct, minimum: number) =>
    backgrounds.every(stop => ratio(stop, color) >= minimum);
  const fit = (tone: number, chroma: number, minimum: number) => {
    for (let t = tone; t >= 0 && t <= 100; t += light ? -1 : 1) {
      const color = tint(t, chroma);
      if (readable(color, minimum)) return color;
    }
    return tint(light ? 0 : 100, 0);
  };
  // A custom primary may blend into the gradient. Correct only local controls.
  const hex = (color: Hct) => hexFromArgb(color.toInt());
  return {
    start: hex(start), middle: hex(middle), end: hex(end),
    'played-start': hex(playedStart), 'played-middle': hex(playedMiddle), 'played-end': hex(playedEnd),
    text: light ? hex(tint(13, 10)) : '#fdfdfd',
    muted: hex(fit(light ? 34 : 80, 10, 4.7)),
    accent: hex(readable(accent, 3.1) ? accent : fit(light ? 24 : 85, 54, 3.35)),
    tip: hex(tint(light ? 27 : 91, 44, 4)),
    shadow: hex(tint(5, 10)),
  };
}

type DynamicPalette = ResolvedPalette & { container: string; text: string };
type Palettes = Readonly<Record<string, DynamicPalette>>;
let last: { color: number; monochrome: boolean; palettes: Palettes } | undefined;

// Auto shares the current system mode's colors with the corresponding light or dark tile.
export function dynamicPalettes(seed: string, source: MaterialPreferences['source'] = 'cover'): Palettes {
  const color = argbFromHex(/^#[\da-f]{6}$/i.test(seed) ? seed : '#6750a4');
  // Material normally adds chroma even to a gray seed. Keep achromatic artwork neutral.
  const monochrome = source === 'cover' && !hasCoverHue(seed);
  if (last?.color === color && last.monochrome === monochrome) return last.palettes;

  const palettes: Record<string, DynamicPalette> = {};
  const hct = Hct.fromInt(color);
  const base = themeFromSourceColor(color);
  const { neutral } = base.palettes;
  for (const family of families) {
    const Scheme = monochrome ? SchemeMonochrome : family === 'default' ? undefined : schemeTypes[family];
    for (const mode of ['light', 'dark'] as const) {
      const id = `dynamic-${family}-${mode}`;
      const light = mode === 'light';
      if (!Scheme) {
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
        const scheme = new Scheme(hct, !light, 0);
        palettes[id] = {
          light, monochrome,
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
  last = { color, monochrome, palettes };
  return palettes;
}

export function seedFor(options: MaterialPreferences, cover?: string): string {
  return options.source === 'custom' ? options.seed : cover ?? '#6750a4';
}

export function paletteFor(options: MaterialPreferences, cover: string | undefined, dark: boolean): ResolvedPalette {
  const id = options.scheme;
  if (id === 'custom') {
    return { ...options, secondary: options.linkSecondary ? options.primary : options.secondary };
  }
  if (Object.hasOwn(presets, id)) return presets[id];
  const key = id.replace(/-auto$/, dark ? '-dark' : '-light');
  const palettes = dynamicPalettes(seedFor(options, cover), options.source);
  return palettes[key] ?? palettes[dark ? 'dynamic-default-dark' : 'dynamic-default-light'];
}
