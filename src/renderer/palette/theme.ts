import type { PaletteColor } from '../../shared/palette.js';
import { colorPoint } from '../../shared/palette-extract.js';

// Very dark and near-neutral swatches have unstable hues when Material adds chroma.
export function hasCoverHue(hex: string): boolean {
  const { l, a, b } = colorPoint(hex);
  return l >= 0.14 && Math.hypot(a, b) >= 0.025;
}

/** Cards are already ordered by area. Keep the exact swatch, including for grayscale art. */
export function coverThemeColor(colors: readonly PaletteColor[]): string | undefined {
  return (colors.find(color => hasCoverHue(color.hex)) ?? colors[0])?.hex;
}
