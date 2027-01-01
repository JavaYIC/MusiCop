import type { Stats } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Song } from '../shared/contracts.js';
import { hasEdition, normalizeIsrc } from '../shared/recording.js';
import { audioTypes } from './audio-content-type.js';
import { localFolder, validAudioFile } from './lyric-generation/sofa.js';

export const artistAliases = Symbol('catalogue artist aliases');
type Reference = Song & { [artistAliases]?: string[][] };
type Entry = { file: string; info: Stats; title: string; artist: string; album: string; codes: string[]; duration: number };

export function sameFile(a: Stats, b: Stats): boolean {
  return b.isFile() && b.nlink === 1 && a.dev === b.dev && a.ino === b.ino &&
    a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function key(value?: string): string {
  return (value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function titles(song: Song) {
  return [key(song.title), ...key(song.alias).split(' / ').filter(Boolean)];
}

function matches(entry: Entry, song: Reference) {
  if (Math.abs(entry.duration - song.durationMs) > Math.min(1000, song.durationMs * 0.01)) return false;
  const expected = normalizeIsrc(song.isrc);
  const verified = expected && entry.codes.length && entry.codes.every(code => normalizeIsrc(code) === expected);
  if (expected && entry.codes.length && !verified) return false;
  const credits = key(song.artist).split(' / ');
  // Require every credit in order. AC/DC and duos with "&" are single names.
  if (entry.artist !== key(song.artist)) {
    const names = entry.artist.split(/\s*(?:、|;|\s\/\s)\s*/u);
    if (names.length !== credits.length || names.some((name, i) => !name ||
        (name !== credits[i] && !song[artistAliases]?.[i]?.some(alias => key(alias) === name)))) return false;
  }
  if (entry.title === key(song.title) && entry.album === key(song.album)) return true;
  // Neither display aliases nor matching durations establish a recording identity.
  return !!verified && titles(song).includes(entry.title) &&
    ![song.title, song.album, entry.title, entry.album].some(hasEdition);
}

// One in-memory index per authorized folder. Unchanged entries cost only a stat
// on refresh. Never store a playable grant or follow links into other folders.
export class RecordingIndex {
  private entries = new Map<string, Entry>();
  private byTitle = new Map<string, Set<Entry>>();
  private names = new Map<string, string[]>();
  private listing?: Promise<void>;
  private building?: Promise<void>;
  private stamp?: number;
  private refreshAt = 0;

  constructor(readonly root: string, private signal: AbortSignal) {}

  private async read(file: string): Promise<Entry | undefined> {
    const previous = this.entries.get(file);
    try {
      const info = await lstat(file);
      if (previous && sameFile(previous.info, info)) return previous;
      this.remove(file);
      if (this.signal.aborted || !info.isFile() || info.nlink !== 1) return;
      if (!await validAudioFile(file) || path.dirname(await realpath(file)) !== this.root) return;
      const { parseFile } = await import('music-metadata');
      const { common, format } = await parseFile(file, { skipCovers: true, duration: true });
      if (!format.duration || !Number.isFinite(format.duration) || format.hasVideo || format.hasAudio === false ||
          !sameFile(info, await lstat(file)) || this.signal.aborted) return;
      const title = key(common.title), album = key(common.album);
      const artist = key(common.artists && common.artists.length > 1 ? common.artists.join(' / ') : common.artist);
      if (!title || !artist || !album || [title, artist, album].some(s => s.length > 1024)) return;
      const entry = { file, info, title, artist, album, codes: common.isrc ?? [], duration: format.duration * 1000 };
      this.remove(file);
      this.entries.set(file, entry);
      const bucket = this.byTitle.get(title) ?? new Set<Entry>();
      bucket.add(entry);
      this.byTitle.set(title, bucket);
      return entry;
    } catch { /* Ignore unreadable files independently. */ }
  }

  private async current(entry: Entry) {
    const info = await lstat(entry.file).catch(() => undefined);
    return !!info && sameFile(entry.info, info);
  }

  private remove(file: string) {
    const old = this.entries.get(file);
    if (!old) return;
    this.entries.delete(file);
    const bucket = this.byTitle.get(old.title);
    bucket?.delete(old);
    if (!bucket?.size) this.byTitle.delete(old.title);
  }

  async refresh() {
    if (this.listing) return this.listing;
    this.listing = this.list().finally(() => { this.listing = undefined; });
    return this.listing;
  }

  private async list() {
    const { mtimeMs } = await lstat(this.root);
    if (this.signal.aborted || (mtimeMs === this.stamp && Date.now() < this.refreshAt)) return;
    const names = new Map<string, string[]>();
    const paths = new Set<string>();
    for (const item of await readdir(this.root, { withFileTypes: true })) {
      const ext = path.extname(item.name);
      if (!item.isFile() || !Object.hasOwn(audioTypes, ext.toLowerCase())) continue;
      const file = path.join(this.root, item.name);
      const stem = key(path.basename(item.name, ext)).replace(/\s+\(\d+\)$/u, '');
      const group = names.get(stem) ?? [];
      group.push(file);
      names.set(stem, group);
      paths.add(file);
    }
    this.names = names;
    this.stamp = mtimeMs;
    this.refreshAt = Date.now() + 60_000;
    for (const file of this.entries.keys()) if (!paths.has(file)) this.remove(file);
    this.building = this.scan(paths, names);
  }

  private async scan(files: Set<string>, generation: Map<string, string[]>) {
    for (const file of files) {
      if (this.signal.aborted || generation !== this.names || localFolder(this.root) !== this.root) break;
      await this.read(file);
    }
  }

  private async indexed(song: Song, signal: AbortSignal) {
    for (const title of titles(song)) {
      for (const entry of [...(this.byTitle.get(title) ?? [])]) {
        if (signal.aborted || this.signal.aborted) return;
        if (matches(entry, song) && await this.current(entry)) return entry;
      }
    }
  }

  async find(song: Song, signal: AbortSignal) {
    const title = key(song.title), artist = key(song.artist);
    if (!title || !artist || !key(song.album) || !Number.isFinite(song.durationMs) || song.durationMs <= 0) return;
    await this.refresh();
    // Prioritize common filenames during a cold scan. Never derive paths from metadata.
    const names = [artist, artist.replaceAll(' / ', '、')].flatMap(a => [title + ' - ' + a, a + ' - ' + title]);
    const paths = new Set([...names, title].flatMap(name => this.names.get(name) ?? []));
    const numbered = (file: string) => Number(/\s+\(\d+\)\.[^.]+$/u.test(file));
    for (const file of [...paths].sort((a, b) => numbered(a) - numbered(b)).slice(0, 8)) {
      if (signal.aborted || this.signal.aborted) return;
      const entry = await this.read(file);
      if (entry && matches(entry, song)) return entry;
    }
    const found = await this.indexed(song, signal);
    if (found || signal.aborted || this.signal.aborted) return found;
    await this.building;
    return this.indexed(song, signal);
  }
}
