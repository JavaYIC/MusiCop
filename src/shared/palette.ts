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

/** Build the wire object from a narrow allowlist, never serialize the IPC input verbatim. */
export function paletteJson(value: unknown): string | undefined {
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
  return JSON.stringify({ version: 1, colors });
}
