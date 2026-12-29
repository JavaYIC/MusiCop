import { shallowReactive } from 'vue';
import type { RendererMusicApi, Song } from '../../shared/contracts.js';
import type { PaletteColor, PaletteCommand, PaletteHudCommand, PaletteHudStatus, PaletteStatus } from '../../shared/palette.js';
import { safeArtwork } from '../artwork.js';
import { coverFor } from '../dom.js';
import { songKey } from '../library.js';
import { PaletteFeed } from './feed.js';
import { CoverSampler } from './sampler.js';

export interface PaletteView {
  status: PaletteStatus;
  hud: PaletteHudStatus;
  hudBusy: boolean;
  hudFailed: boolean;
  busy: boolean;
  failed: boolean;
  loading: boolean;
  colors: PaletteColor[];
}

export function connectPalette(api: RendererMusicApi) {
  const { paletteBridge, paletteHud, publishPalette, onPaletteStatus, onPaletteHudStatus } = api;
  if (!paletteBridge || !paletteHud || !publishPalette || !onPaletteStatus || !onPaletteHudStatus) return;
  const view = shallowReactive<PaletteView>({
    status: 'off', busy: false, failed: false, loading: false, colors: [],
    hud: 'off', hudBusy: false, hudFailed: false,
  });
  let feed: PaletteFeed | undefined;
  let sampler: CoverSampler | undefined;
  let current: Song | undefined;
  let following: Song | undefined;
  let prefetch: number | undefined;
  let revision = 0;
  let hudRevision = 0;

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

  const syncFeed = (joined: boolean): void => {
    if (view.status === 'off' && view.hud !== 'on') return stop();
    // A second consumer gets the last result without a refetch or a second song event.
    if (feed) {
      if (joined && view.colors.length) void publishPalette(view.colors, false).catch(() => { view.failed = true; });
      return;
    }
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

  const sync = (status: PaletteStatus): void => {
    revision++;
    const joined = view.status === 'off' && status !== 'off';
    view.status = status;
    syncFeed(joined);
  };

  const syncHud = (status: PaletteHudStatus): void => {
    hudRevision++;
    const joined = view.hud !== 'on' && status === 'on';
    view.hud = status;
    syncFeed(joined);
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

  const hudCommand = async (action: PaletteHudCommand): Promise<void> => {
    if (view.hudBusy) return;
    view.hudBusy = true;
    view.hudFailed = false;
    const before = hudRevision;
    try {
      const status = await paletteHud(action);
      if (before === hudRevision) syncHud(status);
    } catch { view.hudFailed = true; }
    finally { view.hudBusy = false; }
  };

  const unsubscribe = onPaletteStatus(sync);
  const unsubscribeHud = onPaletteHudStatus(syncHud);
  window.addEventListener('pagehide', () => {
    unsubscribe();
    unsubscribeHud();
    revision++;
    hudRevision++;
    stop();
  }, { once: true });
  void command('status');
  void hudCommand('status');
  return { view, select, prepare, command, hudCommand };
}
