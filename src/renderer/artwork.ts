import { sampleSide } from '../shared/palette.js';

/** The theme and palette sample the same anonymous cover, never the audio URL. */
export function safeArtwork(value?: string): string | undefined {
  if (!value) return undefined;
  if (/^\.\/demo-(morning|shore|lantern)\.webp$/.test(value)) return new URL(value, location.href).href;
  let url: URL;
  try { url = new URL(value, location.href); } catch { return undefined; }
  if (url.username || url.password) return undefined;
  if (url.protocol === 'https:' || (url.protocol === 'app:' && url.host === 'player')) return url.href;
  return undefined;
}

const pending = new Map<string, Promise<HTMLImageElement | undefined>>();
const samples = new WeakMap<HTMLImageElement, { url: string; data: Uint8ClampedArray }>();

export function readArtwork(url: string, priority: 'theme' | 'current' | 'upcoming'): Promise<HTMLImageElement | undefined> {
  const found = pending.get(url);
  if (found) return found;
  const request = new Promise<HTMLImageElement | undefined>(resolve => {
    const source = new URL(url);
    if (priority !== 'theme' && /^p\d+\.music\.126\.net$/.test(source.hostname)) {
      source.searchParams.set('param', '200y200');
    }
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    if (priority === 'upcoming') image.fetchPriority = 'low';
    function finish(loaded: boolean): void {
      window.clearTimeout(timeout);
      image.onload = image.onerror = null;
      resolve(loaded ? image : undefined);
    }
    const timeout = window.setTimeout(() => {
      finish(false);
      image.removeAttribute('src');
    }, 8000);
    image.onload = () => finish(true);
    image.onerror = () => finish(false);
    image.src = source.href;
  }).finally(() => pending.delete(url));
  pending.set(url, request);
  return request;
}

export function coverSample(image: HTMLImageElement): Uint8ClampedArray | undefined {
  if (!image.naturalWidth || !image.naturalHeight) return;
  const url = image.currentSrc || image.src;
  const cached = samples.get(image);
  if (cached?.url === url) return cached.data;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = sampleSide;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;
  try {
    context.drawImage(image, 0, 0, sampleSide, sampleSide);
    const data = context.getImageData(0, 0, sampleSide, sampleSide).data;
    samples.set(image, { url, data });
    return data;
  } catch {
    // A displayable cover can still disallow pixel access.
    return;
  }
}
