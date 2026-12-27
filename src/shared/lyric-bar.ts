export type BarLine = {
  index: number;
  active: boolean;
  text: string;
  translation?: string;
  pronunciation?: string;
  words?: readonly { text: string; startTime: number; duration: number }[];
};

// These fields belong to a single look. Both looks share the typography,
// placement, language selection and karaoke preferences below.
const solid = {
  backgroundMode: 'custom', backgroundColor: '#ffffff', backgroundOpacity: 1, blur: 0,
  textMode: 'custom', textColor: '#666666', textOpacity: 1,
  outline: false, outlineMode: 'shadow', outlineColor: '#000000', outlineOpacity: 1, outlineWidth: .5,
  borderMode: 'custom', borderColor: '#7f7f7f', borderOpacity: .1, borderWidth: 0, clipBackground: true,
  radius: 12,
  shadowColor: '#000000', shadowOpacity: 0, shadowBlur: 8, shadowSpread: -4, shadowX: 0, shadowY: 1,
};

type Look = typeof solid;

const frostedLook: Look = {
  ...solid,
  backgroundMode: 'auto', backgroundOpacity: .75, blur: 12,
  textMode: 'auto', borderWidth: 1, shadowOpacity: .3,
};

const common = {
  enabled: true, frosted: false, mouseThrough: true, hideIfEmpty: false,
  positionX: 'right', positionY: 'bottom', attached: false, dockCentered: false,
  adaptiveWidth: true, fixedWidth: 400, innerPadding: 6, stretchToEdges: false,
  textAlign: 'center', fontSize: 20, fontFamily: '', followPlayerFont: false,
  surroundingLines: false, showTranslation: true, showRomaji: false,
  waitingDots: true, fadeEdges: true,
  wordAnimation: true, wordColor: '#22c55e', wordLift: 3, wordGlow: true,
};

type Values = typeof common & Look;
export type BarSettings = Values & { alternateAppearance?: Look };
export const defaultBar: BarSettings = { ...common, ...solid };

type Bound = readonly [number, number];
const opacity: Bound = [0, 1];
export const barLimits: Partial<Record<keyof BarSettings, Bound>> = {
  fixedWidth: [120, 1600], innerPadding: [0, 32], fontSize: [12, 36], wordLift: [0, 8],
  radius: [0, 48], blur: [0, 60], outlineWidth: [0, 4], borderWidth: [0, 8],
  shadowBlur: [0, 60], shadowSpread: [-20, 30], shadowX: [-30, 30], shadowY: [-30, 30],
  backgroundOpacity: opacity, textOpacity: opacity, borderOpacity: opacity,
  outlineOpacity: opacity, shadowOpacity: opacity,
};

const horizontal = ['left', 'center', 'right'];
const choices: Partial<Record<keyof Values, readonly string[]>> = {
  textAlign: horizontal, positionX: horizontal, positionY: ['top', 'center', 'bottom'],
  borderMode: ['custom', 'accent', 'text'], backgroundMode: ['custom', 'cover', 'auto'],
  textMode: ['custom', 'accent', 'auto'], outlineMode: ['stroke', 'shadow'],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readField(name: keyof Values, value: unknown, fallback: Values[keyof Values]) {
  if (typeof fallback === 'boolean') return typeof value === 'boolean' ? value : fallback;
  if (typeof fallback === 'number') {
    const range = barLimits[name];
    if (!range || typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(range[1], Math.max(range[0], value));
  }
  if (typeof value !== 'string') return fallback;
  if (name === 'fontFamily') return value.slice(0, 200);
  if (name.endsWith('Color')) return /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  return choices[name]?.includes(value) ? value : fallback;
}

function readGroup<T extends Look | typeof common>(defaults: T, data: Record<string, unknown>): T {
  const output = { ...defaults };
  for (const name of Object.keys(defaults) as (keyof T & keyof Values)[]) {
    if (Object.hasOwn(data, name)) {
      const fallback = defaults[name] as Values[keyof Values];
      output[name] = readField(name, data[name], fallback) as T[typeof name];
    }
  }
  return output;
}

export function normalizeBar(raw: unknown): BarSettings {
  if (!isRecord(raw)) return { ...defaultBar };
  const shared = readGroup(common, raw);
  const result: BarSettings = { ...shared, ...readGroup(shared.frosted ? frostedLook : solid, raw) };
  if (Object.hasOwn(raw, 'alternateAppearance') && isRecord(raw.alternateAppearance)) {
    result.alternateAppearance = readGroup(shared.frosted ? solid : frostedLook, raw.alternateAppearance);
  }
  return result;
}

export function switchLook(settings: BarSettings, frosted: boolean): BarSettings {
  const current = normalizeBar(settings);
  if (current.frosted === frosted) return current;
  const alternateAppearance = readGroup(solid, current);
  const next = current.alternateAppearance ?? (frosted ? frostedLook : solid);
  return { ...current, ...next, frosted, alternateAppearance };
}

export function resetLook(settings: BarSettings): BarSettings {
  const current = normalizeBar(settings);
  return { ...current, ...(current.frosted ? frostedLook : solid) };
}

// Layout overrides are temporary. Undocking restores the original anchors.
export function layoutBar(settings: BarSettings): BarSettings {
  const dock = settings.dockCentered;
  return {
    ...settings,
    positionX: dock ? 'center' : settings.positionX,
    positionY: dock ? 'bottom' : settings.positionY,
    attached: dock || (settings.attached && settings.positionY === 'bottom'),
  };
}

function sameFields(input: unknown, expected: Record<string, unknown>): boolean {
  if (!isRecord(input) || Object.keys(input).length !== Object.keys(expected).length) return false;
  return Object.entries(expected).every(([key, value]) =>
    Object.hasOwn(input, key) && (isRecord(value) ? sameFields(input[key], value) : input[key] === value));
}

// Reads can recover old or partial settings. Writes must be lossless.
export function barSnapshot(value: BarSettings): BarSettings {
  const normalized = normalizeBar(value);
  if (!sameFields(value, normalized)) throw new Error('Invalid lyric bar settings');
  return normalized;
}
