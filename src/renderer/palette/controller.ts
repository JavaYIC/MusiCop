import { shallowReactive } from 'vue';
import type { RendererMusicApi, Song } from '../../shared/contracts.js';
import type { PaletteColor, PaletteCommand, PaletteStatus } from '../../shared/palette.js';
import { safeArtwork } from '../artwork.js';
import { coverFor } from '../dom.js';
import { songKey } from '../library.js';
import { PaletteFeed } from './feed.js';
import { CoverSampler } from './sampler.js';

export interface PaletteView {
  status: PaletteStatus;
  busy: boolean;
  failed: boolean;
  loading: boolean;
  colors: PaletteColor[];
}

export function connectPalette(api: RendererMusicApi) {
  const { paletteBridge, publishPalette, onPaletteStatus } = api;
  if (!paletteBridge || !publishPalette || !onPaletteStatus) return;
  const view = shallowReactive<PaletteView>({
    status: 'off', busy: false, failed: false, loading: false, colors: [],
  });
  let feed: PaletteFeed | undefined;
  let sampler: CoverSampler | undefined;
  let current: Song | undefined;
  let following: Song | undefined;
  let prefetch: number | undefined;
  let revision = 0;

  function prepare(song?: Song): void {
    following = song;
    window.clearTimeout(prefetch);
    if (!feed || !song) return;
    prefetch = window.setTimeout(() => feed?.prepare(safeArtwork(coverFor(song))), 1000);
  }

  function select(song: Song): void {
    current = song;
    feed?.select(songKey(song), safeArtwork(coverFor(song)));
  }

  function stop(): void {
    window.clearTimeout(prefetch);
    feed?.close();
    sampler?.close();
    feed = sampler = undefined;
    view.loading = false;
    view.colors = [];
  }

  const sync = (status: PaletteStatus): void => {
    revision++;
    view.status = status;
    if (status === 'off') return stop();
    if (feed) return;
    const reader = sampler = new CoverSampler();
    feed = new PaletteFeed((url, upcoming) => reader.read(url, upcoming), (colors, changed, loading) => {
      view.colors = colors;
      view.loading = loading;
      void publishPalette(colors, changed).catch(() => {
        if (reader === sampler) view.failed = true;
      });
    });
    if (current) select(current);
    prepare(following);
  };

  const command = async (action: PaletteCommand): Promise<void> => {
    if (view.busy) return;
    view.busy = true;
    view.failed = false;
    const before = revision;
    try {
      const status = await paletteBridge(action);
      if (before === revision) sync(status);
    } catch { view.failed = true; }
    finally { view.busy = false; }
  };

  const unsubscribe = onPaletteStatus(sync);
  window.addEventListener('pagehide', () => {
    unsubscribe();
    stop();
  }, { once: true });
  void command('status');
  return { view, select, prepare, command };
}
