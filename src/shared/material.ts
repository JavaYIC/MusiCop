import { dynamicIds, presets, type MaterialPalette } from './material-presets.js';

export interface MaterialPreferences extends MaterialPalette {
  scheme: string;
  source: 'cover' | 'custom';
  seed: string;
  linkSecondary: boolean;
  hideLogo: boolean;
  capsule: boolean;
  classicLayout: boolean;
  floating: boolean;
  transparent: boolean;
  ignorePlayer: boolean;
  ignoreComments: boolean;
}

export const materialDefaults: MaterialPreferences = {
  scheme: 'dynamic-default-auto',
  source: 'cover',
  seed: '#bde6fb',
  ...presets['dark-blue'],
  linkSecondary: true,
  hideLogo: false,
  capsule: false,
  classicLayout: false,
  floating: false,
  transparent: false,
  ignorePlayer: false,
  ignoreComments: false,
};

export function normalizeMaterial(input: unknown): MaterialPreferences {
  const out = { ...materialDefaults };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  const data = input as Record<string, unknown>;
  const id = data.scheme;
  if (typeof id === 'string' && (id === 'custom' || dynamicIds.includes(id) || Object.hasOwn(presets, id))) {
    out.scheme = id;
  }
  if (data.source === 'custom') out.source = 'custom';
  for (const key of ['seed', 'primary', 'secondary', 'background', 'surface'] as const) {
    const value = data[key];
    if (typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value)) out[key] = value.toLowerCase();
  }
  for (const key of ['light', 'linkSecondary', 'hideLogo', 'capsule', 'classicLayout',
    'floating', 'transparent', 'ignorePlayer', 'ignoreComments'] as const) {
    const value = data[key];
    if (typeof value === 'boolean') out[key] = value;
  }
  return out;
}
