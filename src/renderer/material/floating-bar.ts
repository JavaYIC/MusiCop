import type { PaletteColor } from '../../shared/palette.js';
import { black, blend, hex, luminance, rgb, white, type Rgb } from '../palette/rgb.js';
import { coverThemeColor, hasCoverHue } from '../palette/theme.js';

/** Keep the main HUD swatch under the transport. Don't stretch tiny details across half the bar. */
export function barSwatches(colors: readonly PaletteColor[]): readonly string[] {
  const primary = coverThemeColor(colors);
  if (!primary) return [];
  const others = colors.filter(c => c.hex !== primary && c.weight >= 0.05 && hasCoverHue(c.hex));
  return [others[1]?.hex ?? primary, primary, others[0]?.hex ?? primary];
}

// Blend only toward black or white. Scaling all RGB differences equally preserves
// the swatch hue, even for pale artwork where adding chroma would invent a color.
function shade(source: Rgb, target: number): string {
  let low = black;
  let high = white;
  if (luminance(source) < target) low = source;
  else high = source;
  for (let i = 0; i < 10; i++) {
    const mid = blend(low, high, 0.5);
    if (luminance(mid) < target) low = mid;
    else high = mid;
  }
  return hex(blend(low, high, 0.5));
}

export function floatingBarColors(colors: readonly PaletteColor[], light: boolean) {
  const [left = black, center = black, right = black] = barSwatches(colors).map(rgb);
  // The same three swatches stay in place as the progress mask moves. Separate
  // luminance bands keep the labels legible and progress visible on solid covers.
  return {
    start: shade(left, light ? 0.68 : 0.035),
    middle: shade(center, light ? 0.82 : 0.047),
    end: shade(right, light ? 0.64 : 0.063),
    'played-start': shade(left, light ? 0.50 : 0.097),
    'played-middle': shade(center, light ? 0.56 : 0.12),
    'played-end': shade(right, light ? 0.52 : 0.108),
    text: light ? '#171717' : '#fdfdfd',
    muted: shade(center, light ? 0.048 : 0.80),
    accent: shade(center, light ? 0.03 : 0.62),
    tip: shade(center, light ? 0.05 : 0.84),
    shadow: shade(center, 0.006),
  };
}
