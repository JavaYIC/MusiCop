import type { Point, Rectangle } from 'electron';

// All coordinates here and in desktop-windows are work-area DIPs, including negative origins.
const gap = 4;
const margin = 24;
const stripHeight = 86;
const edge = 12;
const snap = 26;
const release = 42;

export interface PalettePlacement {
  bounds: Rectangle;
  side: 'above' | 'below' | 'free';
}

const clamp = (n: number, start: number, end: number) => Math.max(start, Math.min(n, end));

export function fitWindow(bounds: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(area.width, bounds.width);
  const height = Math.min(area.height, bounds.height);
  return {
    x: clamp(bounds.x, area.x, area.x + area.width - width),
    y: clamp(bounds.y, area.y, area.y + area.height - height),
    width, height,
  };
}

export function freePalette(count: number, area: Rectangle, origin?: Point, dragging = false): Rectangle {
  const width = Math.max(126, 20 + 70 * count);
  const height = stripHeight;
  const bounds = fitWindow({
    x: origin?.x ?? area.x + area.width - width - margin,
    y: origin?.y ?? area.y + margin, width, height,
  }, area);
  if (dragging) {
    const right = area.x + area.width - bounds.width;
    const bottom = area.y + area.height - bounds.height;
    if (bounds.x - area.x <= edge) bounds.x = area.x;
    else if (right - bounds.x <= edge) bounds.x = right;
    if (bounds.y - area.y <= edge) bounds.y = area.y;
    else if (bottom - bounds.y <= edge) bounds.y = bottom;
  }
  return bounds;
}

function docked(player: Rectangle, area: Rectangle, height: number, side: 'above' | 'below'): PalettePlacement {
  const y = side === 'above' ? player.y - gap - height : player.y + player.height + gap;
  return { bounds: fitWindow({ ...player, y, height }, area), side };
}

function aligned(a: Rectangle, b: Rectangle): boolean {
  return Math.abs(a.x + a.width / 2 - b.x - b.width / 2) <= Math.max(a.width, b.width) / 2;
}

/** Keep a dock when the preferred side fits. Never obscure controls on a short display. */
export function attachPalette(player: Rectangle, area: Rectangle, preferred: 'above' | 'below',
                              proposed?: Rectangle, latched = false): PalettePlacement | undefined {
  const height = Math.min(area.height, stripHeight);
  if (proposed && !aligned(proposed, player)) return;
  const top = player.y - area.y >= height + gap;
  const bottom = area.y + area.height - player.y - player.height >= height + gap;
  if (!top && !bottom) return;
  const choices = [
    ...(top ? [docked(player, area, height, 'above')] : []),
    ...(bottom ? [docked(player, area, height, 'below')] : []),
  ];
  if (!proposed) return choices.find(item => item.side === preferred) ?? choices[0];
  const distance = latched ? release : snap;
  // Near the top of a display the pointer cannot reach the usual target above the player.
  if (!top && Math.abs(proposed.y - area.y) <= distance) return choices[0];
  return choices.find(item => Math.abs(item.bounds.y - proposed.y) <= distance);
}

/** When the mini player itself is dragged, it can snap to a stationary color strip. */
export function attachPlayer(player: Rectangle, palette: Rectangle, area: Rectangle, latched: boolean) {
  if (!aligned(player, palette) || palette.x + palette.width <= area.x || palette.x >= area.x + area.width ||
      palette.y + palette.height <= area.y || palette.y >= area.y + area.height) return;
  const limit = latched ? release : snap;
  for (const side of ['above', 'below'] as const) {
    const y = side === 'above' ? palette.y + palette.height + gap : palette.y - player.height - gap;
    if (Math.abs(y - player.y) > limit) continue;
    const bounds = fitWindow({ ...player, x: palette.x, y }, area);
    if (bounds.y === y) return { bounds, side };
  }
}
