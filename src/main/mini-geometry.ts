import type { Point, Rectangle, Size } from 'electron';
import { adaptiveMinimum, fitMiniWidth, miniLayout } from '../shared/mini-layout.js';

// The operating system places a window in whole DIPs, rounding its two edges
// outwards to physical pixels. On a fractional display, even the origin can
// affect its size. Prefer the closest origin that preserves the requested span.
function axis(at: number, pixels: number, scale: number, origin: number, start: number, length: number) {
  const rounded = Number.isInteger(scale) ? Math.round(pixels / scale) : Math.floor(pixels / scale);
  const size = Math.min(length, Math.max(1, rounded));
  const clamp = (value: number) => Math.max(start, Math.min(value, start + length - size));
  const nearest = clamp(Math.round(at));
  if (Number.isInteger(scale)) return { at: nearest, size };
  let best = nearest;
  let error = Infinity;
  for (const offset of [0, -1, 1, -2, 2]) {
    const candidate = clamp(nearest + offset);
    const first = candidate - origin;
    const span = Math.ceil((first + size) * scale) - Math.floor(first * scale);
    const delta = Math.abs(span - pixels);
    if (delta < error) {
      best = candidate;
      error = delta;
      if (delta === 0) break;
    }
  }
  return { at: best, size };
}

/** Keep the preferred size independent of rounding and temporary work-area constraints. */
export function miniBounds(at: Point, pixels: Size, scale: number, display: Rectangle, area: Rectangle): Rectangle {
  const x = axis(at.x, pixels.width, scale, display.x, area.x, area.width);
  const y = axis(at.y, pixels.height, scale, display.y, area.y, area.height);
  return { x: x.at, y: y.at, width: x.size, height: y.size };
}

export function miniOrigin(point: Point, start: Point, bounds: Rectangle, from: number, to: number): Point {
  return {
    x: point.x - Math.round((start.x - bounds.x) * from / to),
    y: point.y - Math.round((start.y - bounds.y) * from / to),
  };
}

export function resizeMini(pixels: Size, dx: number, dy: number, scale: number,
                           bounds: Rectangle, area: Rectangle): Size {
  // A drag that starts on the strip is vertical for the entire gesture.
  const maxWidth = Math.floor((area.x + area.width - bounds.x) * scale);
  const maxHeight = Math.floor((area.y + area.height - bounds.y) * scale);
  const width = miniLayout(pixels) === 'strip' ? adaptiveMinimum.width
    : Math.max(adaptiveMinimum.width, Math.min(pixels.width + Math.round(dx * scale), maxWidth));
  const height = Math.max(adaptiveMinimum.height, Math.min(pixels.height + Math.round(dy * scale), maxHeight));
  return fitMiniWidth({ width, height });
}
