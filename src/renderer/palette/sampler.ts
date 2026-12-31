import type { PaletteColor } from '../../shared/palette.js';
import { extractCoverColors } from '../../shared/palette-extract.js';
import { coverSample, readArtwork } from '../artwork.js';
import { CoverPalettes } from './feed.js';

/** Keep URLs and song details out of the worker. Only post the small pixel sample. */
class CoverSampler {
  private worker?: Worker;
  private closed = false;
  private ticket = 0;
  private jobs = new Map<number, (colors: PaletteColor[]) => void>();

  async read(url: string, upcoming: boolean): Promise<PaletteColor[]> {
    const image = await readArtwork(url, upcoming ? 'upcoming' : 'current');
    if (!image || this.closed) return [];
    const sample = coverSample(image);
    if (!sample) return [];
    // Capacitor may not support module workers for its local scheme.
    if (document.documentElement.dataset.platform === 'ios' || typeof Worker === 'undefined') {
      return extractCoverColors(sample);
    }
    if (!this.worker) {
      const worker = new Worker(new URL('./analyze.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<{ id: number; colors: PaletteColor[] }>) => {
        this.jobs.get(data.id)?.(data.colors);
      };
      worker.onerror = worker.onmessageerror = () => this.reset();
      this.worker = worker;
    }
    const id = ++this.ticket;
    const worker = this.worker;
    return new Promise(resolve => {
      const timeout = window.setTimeout(() => this.reset(), 8000);
      this.jobs.set(id, colors => {
        window.clearTimeout(timeout);
        this.jobs.delete(id);
        resolve(colors);
      });
      try { worker.postMessage({ id, sample }); }
      catch { this.reset(); }
    });
  }

  private reset(): void {
    this.worker?.terminate();
    this.worker = undefined;
    for (const finish of this.jobs.values()) finish([]);
  }

  close(): void {
    this.closed = true;
    this.reset();
  }
}

// The local theme can use the same swatches with all external integrations off.
const sampler = new CoverSampler();
export const coverPalettes = new CoverPalettes((url, upcoming) => sampler.read(url, upcoming));
window.addEventListener('pagehide', () => {
  coverPalettes.close();
  sampler.close();
}, { once: true });
