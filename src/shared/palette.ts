/** Local cover palette protocol, v1. No playback or account metadata crosses this boundary. */
export const palettePort = 38461;
export const paletteHost = '127.0.0.1';
export const paletteAddress = 'http://' + paletteHost + ':' + palettePort;
export const palettePath = '/v1/palette';
export const paletteEvents = palettePath + '/events';
export const sampleSide = 48;

export interface PaletteColor {
  hex: string;
  weight: number;
}

export type PaletteStatus = 'off' | 'starting' | 'waiting' | 'occupied' | 'unavailable' | 'listening';
export type PaletteCommand = 'status' | 'enable' | 'disable' | 'retry';
export type PaletteHudCommand = 'status' | 'enable' | 'disable' | 'reset';
export type PaletteHudStatus = 'off' | 'on' | 'failed';
export type PaletteDrag = 'start' | 'move' | 'end' | 'cancel';

export interface PaletteHudFrame {
  colors: PaletteColor[];
  language: 'zh-CN' | 'en';
  side: 'above' | 'below' | 'free';
}

export interface PaletteHudApi {
  subscribe(listener: (frame: PaletteHudFrame) => void): () => void;
  copy(hex: string): Promise<boolean>;
  drag(phase: PaletteDrag): void;
}

/** Build the wire object from a narrow allowlist, never serialize the IPC input verbatim. */
export function paletteColors(value: unknown): PaletteColor[] | undefined {
  if (!Array.isArray(value) || value.length > 5) return;
  const colors: PaletteColor[] = [];
  let sum = 0;
  let ceiling = 1;
  for (const item of value) {
    if (!item || typeof item !== 'object') return;
    const { hex, weight } = item;
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex) ||
        !Number.isFinite(weight) || weight <= 0 || weight > ceiling) return;
    const upper = hex.toUpperCase();
    if (colors.some(color => color.hex === upper)) return;
    colors.push({ hex: upper, weight });
    ceiling = weight;
    sum += weight;
  }
  if (colors.length && Math.abs(sum - 1) > 0.0001) return;
  return colors;
}

export function paletteJson(value: unknown): string | undefined {
  const colors = paletteColors(value);
  if (colors) return JSON.stringify({ version: 1, colors });
}

/** Share the exact same tenths across the plugin preview and the floating cards. */
export function paletteCards(colors: readonly PaletteColor[]) {
  const sum = colors.reduce((total, color) => total + color.weight, 0);
  if (!sum) return [];
  const units = colors.map(color => color.weight / sum * 1000);
  const rounded = units.map(Math.floor);
  const left = 1000 - rounded.reduce((total, value) => total + value, 0);
  const tails = units.map((value, index) => ({ index, tail: value - rounded[index] }));
  for (const { index } of tails.sort((a, b) => b.tail - a.tail).slice(0, left)) rounded[index]++;
  return colors.map(({ hex }, index) => ({
    hex, percent: rounded[index] / 10 + '%', ink: cardInk(hex),
  }));
}

function cardInk(hex: string): string {
  const linear = (start: number) => {
    const component = parseInt(hex.slice(start, start + 2), 16) / 255;
    return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  return (light + 0.05) ** 2 >= 0.0525 ? '#000000' : '#FFFFFF';
}
