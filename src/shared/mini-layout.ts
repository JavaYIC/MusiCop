type MiniSize = { width: number; height: number };

export const adaptiveMinimum = { width: 280, height: 78 } as const;

// Use the visible layout, not the last preset: dragging a cover can turn it into a strip.
export function miniLayout({ width, height }: MiniSize): 'wide' | 'cover' | 'strip' {
  if (width >= 480 && height >= 168 && width >= height * 1.18) return 'wide';
  return height >= 212 ? 'cover' : 'strip';
}

export function fitMiniWidth(size: MiniSize, previous?: MiniSize): MiniSize {
  const narrow = { width: adaptiveMinimum.width, height: size.height };
  // Test vertical growth first. At 168–211 px a horizontal pull on a strip
  // could otherwise jump straight into the wide layout and bypass the lock.
  const candidate = previous && miniLayout(previous) === 'strip' ? narrow : size;
  return miniLayout(candidate) === 'strip' ? narrow : size;
}
