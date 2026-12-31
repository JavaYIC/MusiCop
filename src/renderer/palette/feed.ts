import type { PaletteColor } from '../../shared/palette.js';

type ReadCover = (url: string, upcoming: boolean) => Promise<PaletteColor[]>;

/** One extraction per artwork, shared by the theme, the HUD and upcoming tracks. */
export class CoverPalettes {
  private readonly cached = new Map<string, PaletteColor[]>();
  private readonly pending = new Map<string, Promise<PaletteColor[]>>();
  private closed = false;

  constructor(private readonly read: ReadCover) {}

  get(url: string): PaletteColor[] | undefined {
    return this.cached.get(url);
  }

  load(url: string, upcoming = false): Promise<PaletteColor[]> {
    if (this.closed) return Promise.resolve([]);
    const saved = this.cached.get(url);
    if (saved) return Promise.resolve(saved);
    const active = this.pending.get(url);
    if (active) return active;
    const reading = this.read(url, upcoming).catch(() => []).then(colors => {
      this.pending.delete(url);
      if (!this.closed && colors.length) {
        if (this.cached.size >= 32) this.cached.delete(this.cached.keys().next().value!);
        this.cached.set(url, colors);
      }
      return colors;
    });
    this.pending.set(url, reading);
    return reading;
  }

  close(): void {
    this.closed = true;
    this.pending.clear();
    this.cached.clear();
  }
}

/** Only a selected track can publish colors outside the theme. */
export class PaletteFeed {
  private current?: { key: string; url?: string };
  private closed = false;

  constructor(
    private readonly covers: CoverPalettes,
    private readonly publish: (colors: PaletteColor[], changed: boolean, loading: boolean) => void,
  ) {}

  select(key: string, url?: string): void {
    if (this.closed || (this.current?.key === key && this.current.url === url)) return;
    const selection = this.current = { key, url };
    const saved = url ? this.covers.get(url) : undefined;
    this.publish(saved ?? [], true, !!url && !saved);
    if (!url || saved) return;
    void this.covers.load(url).then(colors => {
      if (this.current === selection) this.publish(colors, false, false);
    });
  }

  async prepare(url?: string): Promise<PaletteColor[] | undefined> {
    if (!url || this.closed || url === this.current?.url) return;
    return this.covers.load(url, true);
  }

  close(): void {
    this.closed = true;
    this.current = undefined;
  }
}
