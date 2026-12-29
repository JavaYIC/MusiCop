import path from 'node:path';
import { paletteColors, type PaletteColor } from '../shared/palette.js';
import type { ScreenState, WallpaperCommand, WallpaperFrame, WallpaperView } from '../shared/wallpaper.js';
import { indexWallpapers, readJson, saveJson, type ImageEntry } from './wallpaper-library.js';
import { chooseImage, folderFor, groupByFolder, targets } from './wallpaper-match.js';
import type { DesktopSnapshot, Monitor, WallpaperHost } from './wallpaper-native.js';
import { WallpaperOwnership } from './wallpaper-ownership.js';
import { editSettings, settingsFrom } from './wallpaper-settings.js';

const emptyProgress = () => ({ total: 0, done: 0, skipped: 0, cached: 0 });
const idle = (): WallpaperFrame => ({ sequence: 0, colors: [], playing: false });
const screenOrder = (a: Monitor, b: Monitor) => Number(b.primary) - Number(a.primary) || a.x - b.x || a.y - b.y;

/** One writer for the whole desktop. Reading the library never holds the writer queue. */
export class WallpaperService {
  private readonly preferences: string;
  private readonly cache: string;
  private readonly owner: WallpaperOwnership;
  private settings = settingsFrom(undefined);
  private desktop: DesktopSnapshot = { screens: [], blocked: '' };
  private storageFailed = false;
  private indexFailed = false;
  private library = new Map<string, ImageEntry[]>();
  private progress = emptyProgress();
  private scan?: AbortController;
  private indexing?: Promise<void>;
  private queue: Promise<void>;
  private play = idle();
  private ahead?: { key: string; choices: Map<string, string> };
  private variation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private displayTimer?: ReturnType<typeof setTimeout>;
  private revision = 0;
  private closing = false;

  constructor(profile: string, private readonly host: WallpaperHost,
              private readonly notify: (view: WallpaperView) => void) {
    this.preferences = path.join(profile, 'cover-wallpaper.json');
    this.cache = path.join(profile, 'cover-wallpaper-cache.json');
    this.owner = new WallpaperOwnership(path.join(profile, 'cover-wallpaper-restore.json'), host);
    this.queue = this.initialize();
  }

  private async initialize(): Promise<void> {
    try {
      this.settings = settingsFrom(await readJson(this.preferences));
      await this.owner.load();
    } catch {
      this.storageFailed = true;
      return;
    }
    if (this.closing) return;
    if (this.settings.enabled) this.index();
    if (this.settings.enabled || this.owner.pending) await this.sync();
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const job = this.queue.then(work);
    this.queue = job.then(() => {}, () => {});
    return job;
  }

  private entries(m: Monitor): ImageEntry[] {
    const dir = folderFor(this.settings, m);
    return dir ? this.library.get(dir.toLowerCase()) ?? [] : [];
  }

  private screenState(m: Monitor): ScreenState {
    const state = this.owner.state(m.id);
    if (state === 'protected') return state;
    if (m.outcome === 'failed' || m.outcome === 'blocked') return 'failed';
    if (!targets(this.settings, m)) return state ?? 'idle';
    if (!m.available) return 'missing';
    if (!folderFor(this.settings, m)) return 'noFolder';
    if (!this.scan && !this.entries(m).length) return 'empty';
    return state ?? 'idle';
  }

  view(): WallpaperView {
    const { enabled, match, target, restore, restoreExit, folder, monitors } = this.settings;
    const { total, done, skipped } = this.progress;
    const reason = this.desktop.blocked;
    const blocked = this.storageFailed ? 'storage' : reason === 'span' ? 'span' :
      ['slideshow', 'dynamic'].includes(reason) ? 'dynamic' : reason ? 'unavailable' :
      this.indexFailed ? 'indexFailed' : '';
    const screens = this.desktop.screens.map(m => {
      const state = this.screenState(m);
      return {
        id: m.id, width: m.width, height: m.height, primary: m.primary, state,
        selected: monitors[m.id]?.selected ?? false, folder: monitors[m.id]?.folder,
        count: this.entries(m).length, image: state === 'managed' ? path.basename(m.current) : undefined,
      };
    });
    const phase = !enabled ? 'off' : this.scan ? 'indexing' : !this.play.playing ? 'paused' :
      !this.play.colors.length ? 'noCover' : screens.some(m => m.state === 'managed') ? 'applied' : 'waiting';
    return {
      enabled, match, target, restore, restoreExit, folder, screens, blocked, phase,
      total, done, skipped, prepared: !!this.ahead,
      canShuffle: !blocked && !this.scan && this.play.playing && !!this.play.colors.length &&
        this.desktop.screens.some(m => targets(this.settings, m) && m.available &&
          this.owner.state(m.id) !== 'protected' && this.entries(m).length > 1),
    };
  }

  private announce(): void {
    if (!this.closing) this.notify(this.view());
  }

  private index(): void {
    this.scan?.abort();
    this.scan = this.ahead = undefined;
    this.library.clear();
    this.progress = emptyProgress();
    this.indexFailed = false;
    const folders = [this.settings.folder, ...Object.values(this.settings.monitors).map(m => m.folder)]
      .filter((dir): dir is string => !!dir);
    if (!folders.length || !this.settings.enabled || this.closing) return;
    const controller = this.scan = new AbortController();
    const { signal } = controller;
    // A previous scan may still be finishing an atomic checkpoint.
    this.indexing = Promise.resolve(this.indexing).then(async () => {
      if (signal.aborted) return;
      try {
        const rows = await indexWallpapers(folders, this.cache, this.host, signal, progress => {
          if (signal.aborted) return;
          this.progress = progress;
          this.announce();
        });
        if (!signal.aborted) this.library = groupByFolder(rows);
      } catch {
        if (!signal.aborted) this.indexFailed = true;
      }
      if (signal.aborted) return;
      this.scan = undefined;
      this.announce();
      if (this.play.playing) this.schedule();
    });
  }

  private pick(list: Monitor[], colors: PaletteColor[], variation = 0): Map<string, string> {
    const used = new Set<string>();
    const choices = new Map<string, string>();
    for (const m of list) {
      const file = chooseImage(colors, m, this.entries(m), this.settings.match, used, variation);
      if (file) {
        choices.set(m.id, file);
        used.add(file.toLowerCase());
      }
    }
    return choices;
  }

  private active(): Monitor[] {
    return this.desktop.screens.filter(m => targets(this.settings, m) && folderFor(this.settings, m));
  }

  private key(list: Monitor[], colors: PaletteColor[]): string {
    return JSON.stringify([colors, list.map(m => [m.id, m.width, m.height])]);
  }

  private prepare(): void {
    const { next } = this.play;
    if (!next?.length || !this.play.playing || this.scan || this.desktop.blocked) return;
    const list = this.active();
    const key = this.key(list, next);
    if (this.ahead?.key === key) return;
    const choices = this.pick(list, next);
    this.ahead = choices.size ? { key, choices } : undefined;
  }

  private async sync(exit = false): Promise<void> {
    if (this.storageFailed || (this.closing && !exit)) return;
    const revision = this.revision;
    const valid = () => exit || (!this.closing && this.revision === revision);
    try {
      const snapshot = await this.host.desktop();
      snapshot.screens.sort(screenOrder);
      this.desktop = snapshot;
      const list = this.active();
      const scope = new Set(list.map(m => m.id));
      let desired = new Map<string, string>();
      if (!exit && !snapshot.blocked && !this.scan && this.play.playing && this.play.colors.length && list.length && valid()) {
        desired = this.variation === 0 && this.ahead?.key === this.key(list, this.play.colors) ?
          this.ahead.choices : this.pick(list, this.play.colors, this.variation);
        this.ahead = undefined;
      }
      const session = exit ? 'exit' : this.settings.enabled ? 'active' : 'off';
      this.desktop = await this.owner.synchronize(snapshot, scope, desired, exit || this.settings.restore, valid, session);
      this.desktop.screens.sort(screenOrder);
      if (valid() && !exit) this.prepare();
    } catch {
      this.desktop = { screens: this.desktop.screens, blocked: 'unavailable' };
    }
    this.announce();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const revision = this.revision;
    this.timer = setTimeout(() => {
      void this.enqueue(async () => {
        if (revision === this.revision && this.settings.enabled) await this.sync();
      });
    }, 250);
  }

  frame(input: WallpaperFrame): void {
    if (this.closing || !this.settings.enabled || this.storageFailed ||
        !Number.isSafeInteger(input?.sequence) || input.sequence <= this.play.sequence ||
        typeof input.playing !== 'boolean') return;
    const colors = paletteColors(input.colors);
    const next = paletteColors(input.next);
    if (!colors) return;
    const recolored = JSON.stringify(colors) !== JSON.stringify(this.play.colors);
    const changed = this.play.playing !== input.playing || recolored;
    if (recolored) this.variation = 0;
    this.play = { sequence: input.sequence, playing: input.playing, colors, next };
    if (changed) {
      this.revision++;
      clearTimeout(this.timer);
      if (input.playing && colors.length && !this.scan) this.schedule();
    } else if (next?.length) this.prepare();
    else if (input.playing && colors.length) this.ahead = undefined;
    this.announce();
  }

  resetPlayback(): void {
    this.revision++;
    clearTimeout(this.timer);
    this.play = idle();
    this.ahead = undefined;
    this.variation = 0;
    this.announce();
  }

  displaysChanged(): void {
    if (this.closing || (!this.settings.enabled && !this.owner.pending)) return;
    this.revision++;
    clearTimeout(this.displayTimer);
    this.displayTimer = setTimeout(() => { void this.enqueue(() => this.sync()); }, 650);
  }

  command(command: WallpaperCommand, folder?: string): Promise<WallpaperView> {
    if (command?.action === 'enable' && command.value === false) this.revision++;
    return this.enqueue(async () => {
      if (command?.action === 'status') return this.view();
      if (this.closing || this.storageFailed || !command ||
          ('id' in command && command.id !== undefined && !this.desktop.screens.some(m => m.id === command.id))) {
        throw new Error('Invalid wallpaper command');
      }
      switch (command.action) {
        case 'shuffle':
          if (!this.view().canShuffle) return this.view();
          this.variation++;
          break;
        case 'resume':
          if (this.owner.state(command.id) !== 'protected') return this.view();
          this.owner.resume(command.id);
          break;
        case 'refresh':
          this.index();
          break;
        default: {
          const settings = editSettings(this.settings, command, folder);
          await saveJson(this.preferences, settings);
          this.settings = settings;
          this.ahead = undefined;
          if (!settings.enabled) this.resetPlayback();
          if (['choose', 'clear', 'enable'].includes(command.action)) this.index();
          break;
        }
      }
      await this.sync();
      return this.view();
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    this.revision++;
    clearTimeout(this.timer);
    clearTimeout(this.displayTimer);
    this.scan?.abort();
    await this.queue;
    await this.indexing;
    if (this.settings.enabled && this.settings.restoreExit && this.owner.pending) await this.sync(true);
  }
}
