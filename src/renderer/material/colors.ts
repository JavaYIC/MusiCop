import {
  Hct, MaterialDynamicColors,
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
