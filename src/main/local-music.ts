import { createHash, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, open, opendir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Lyrics, Song } from '../shared/contracts.js';
import type { LocalCatalog, MusicFolder } from '../shared/local-music.js';
import { libraryLimits } from '../shared/ui-state.js';
import { audioTypes } from './audio-content-type.js';
import { recordingResponse, sameFile } from './local-recordings.js';
import { sameRecording } from './lyric-generation/recording.js';
import { localFolder } from './lyric-generation/sofa.js';
import { playbackFolder } from './playback-library.js';

const prefix = 'app://player/library-audio/';
const maxRoots = 32;
const maxBytes = 512 * 1024 * 1024;
const maxEntries = 80_000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const clean = (value: unknown) => typeof value === 'string' ? value.replace(/[\u0000-\u001f]/gu, ' ').trim().slice(0, 240) : '';
const fileKey = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file;
const rootId = (root: string) => digest(fileKey(root));
const missing = () => new Response(null, { status: 404 });
interface Config { version: 1; folders: string[]; excluded?: string }
interface FileItem {
  codes: string[];
  tagged: boolean;
  file: string;
  root: string;
  folderId: string;
  info: Stats;
  song: Song;
}

function isLocation(value: unknown): value is string {
  return typeof value === 'string' && path.isAbsolute(value) && value.length <= 4096 &&
    value === path.normalize(value) && value !== path.parse(value).root && !/^[/\\]{2}/.test(value) &&
    !value.includes('\0') && (process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(value));
}

async function readConfig(file: string): Promise<Config> {
  const stats = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!stats) return { version: 1, folders: [] };
  if (!stats.isFile() || stats.nlink !== 1 || stats.size > 512 * 1024) throw new Error('Invalid folder settings');
  const config = JSON.parse(await readFile(file, 'utf8'));
  if (config?.version !== 1 || !Array.isArray(config.folders) || config.folders.length > maxRoots ||
      !config.folders.every(isLocation) || (config.excluded !== undefined && !/^[a-f0-9]{64}$/.test(config.excluded))) {
    throw new Error('Invalid folder settings');
  }
  return config;
}

// Use the inspected file descriptor for both tags and artwork. Never resolve
// paths supplied by a renderer, a filename stored in a tag or a remote image.
async function metadata(file: string, root: string, info: Stats, pictures: boolean) {
  const { parseStream } = await import('music-metadata');
  if (path.dirname(await realpath(file)) !== root || !sameFile(info, await lstat(file))) throw new Error('Changed recording');
  const handle = await open(file, 'r');
  try {
    if (!sameFile(info, await handle.stat())) throw new Error('Changed recording');
    const stream = handle.createReadStream({ autoClose: false });
    try {
      return await parseStream(stream, { mimeType: audioTypes[path.extname(file).toLowerCase()], size: info.size },
        { duration: !pictures, skipCovers: !pictures });
    } finally { stream.destroy(); }
  } finally { await handle.close(); }
}

async function readTrack(file: string, root: string, folderId: string, index: Map<string, FileItem>): Promise<FileItem> {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > maxBytes) throw new Error('Unsupported file');
  // A moved/replaced recording must not take over an old queue entry.
  const id = digest([fileKey(file), info.dev, info.ino, info.size, info.mtimeMs].join('\0'));
  const previous = index.get(id);
  if (previous && sameFile(previous.info, info)) return { ...previous, folderId };
  const { common, format } = await metadata(file, root, info, false);
  if (!format.container || format.hasVideo || format.hasAudio === false || !format.codec ||
      !sameFile(info, await lstat(file))) throw new Error('Unplayable file');
  const title = clean(common.title) || clean(path.basename(file, path.extname(file)));
  if (!title) throw new Error('Empty title');
  const durationMs = format.duration && Number.isFinite(format.duration) && format.duration > 0
    ? Math.round(format.duration * 1000) : 0;
  const song: Song = {
    id, source: 'local', title, album: clean(common.album),
    artist: clean(common.artist) || clean(common.artists?.join(' / ')) || clean(common.albumartist), durationMs,
  };
  return { file, root, info, song, folderId, codes: common.isrc ?? [], tagged: !!common.title && !!common.artist };
}

/** Read-only desktop library. Only the native folder picker can add roots.
 * Playback matching and SOFA settings are never modified by this catalog. */
export class LocalMusic {
  private readonly settings: string;
  private index = new Map<string, FileItem>();
  private snapshot?: LocalCatalog;
  private scanning?: Promise<LocalCatalog>;
  private updating = false;
  private readonly grants = new Map<string, { item: FileItem; until: number }>();
  private readonly scopes = new Map<string, AbortController>();
  private readonly pictures = new Map<string, Promise<Uint8Array | undefined>>();
  private reads = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly profile: string) {
    this.settings = path.join(profile, 'music-folders.json');
  }

  catalog(refresh = false): Promise<LocalCatalog> {
    if (this.scanning) return this.scanning;
    if (this.snapshot && !refresh) return Promise.resolve(this.snapshot);
    return this.scanning = this.scan().finally(() => { this.scanning = undefined; });
  }

  async update(action: { add: string[] } | { remove: string }): Promise<LocalCatalog> {
    if (this.updating) throw new Error('Folder change in progress');
    this.updating = true;
    try {
      if (this.scanning) await this.scanning;
      const config = await readConfig(this.settings);
      const inherited = await playbackFolder(this.profile);
      if ('remove' in action) {
        if (!this.snapshot?.folders.some(f => f.id === action.remove)) throw new Error('Unknown folder');
        if (inherited && rootId(inherited) === action.remove) config.excluded = action.remove;
        config.folders = config.folders.filter(value => rootId(value) !== action.remove);
      } else {
        for (const selected of action.add) {
          const root = localFolder(selected);
          if (!root || !isLocation(root)) throw new Error('Choose a music folder');
          if (config.excluded === rootId(root)) delete config.excluded;
          if (inherited && rootId(root) === rootId(inherited)) continue;
          if (!config.folders.some(folder => rootId(root) === rootId(folder))) config.folders.push(root);
        }
        if (config.folders.length > maxRoots) throw new Error('Folder limit reached');
      }
      const temporary = this.settings + '.' + randomUUID();
      try {
        await writeFile(temporary, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
        await rename(temporary, this.settings);
      } finally { await unlink(temporary).catch(() => {}); }
      if ('remove' in action) {
        this.scopes.get(action.remove)?.abort();
        this.scopes.delete(action.remove);
        for (const [key, grant] of this.grants) if (grant.item.folderId === action.remove) this.grants.delete(key);
        for (const [key, item] of this.index) if (item.folderId === action.remove) this.index.delete(key);
      }
      this.snapshot = undefined;
      if (this.scanning) await this.scanning;
      return await this.catalog(true);
    } finally { this.updating = false; }
  }

  private async scan(): Promise<LocalCatalog> {
    const config = await readConfig(this.settings);
    const inherited = await playbackFolder(this.profile);
    const folders: MusicFolder[] = [];
    const roots = [...config.folders];
    if (inherited && rootId(inherited) !== config.excluded) roots.unshift(inherited);
    const seen = new Set<string>();
    const index = new Map<string, FileItem>();
    let visited = 0, skipped = 0, truncated = false;
    for (const chosen of new Set(roots)) {
      const folder: MusicFolder = {
        id: rootId(chosen), name: path.basename(chosen), count: 0, offline: false, inherited: chosen === inherited,
      };
      folders.push(folder);
      if (localFolder(chosen) !== chosen) { folder.offline = true; continue; }
      const pending = [chosen];
      while (pending.length && !truncated) {
        const root = pending.pop()!;
        if (seen.has(fileKey(root))) continue;
        seen.add(fileKey(root));
        if (localFolder(root) !== root) { skipped++; continue; }
        const batch: Promise<void>[] = [];
        try {
          for await (const entry of await opendir(root)) {
            if (++visited > maxEntries || index.size + batch.length >= libraryLimits.tracks) { truncated = true; break; }
            const file = path.join(root, entry.name);
            // Original matching permission covers one directory only. Newly
            // selected roots explicitly include their real subdirectories.
            if (entry.isDirectory() && !folder.inherited) {
              if (pending.length + seen.size >= 4096) truncated = true;
              else pending.push(file);
              continue;
            }
            if (!entry.isFile() || !Object.hasOwn(audioTypes, path.extname(entry.name).toLowerCase())) continue;
            batch.push(readTrack(file, root, folder.id, this.index).then(item => {
              index.set(item.song.id, item);
              folder.count++;
            }, () => { skipped++; }));
            if (batch.length >= 3) { await Promise.all(batch); batch.length = 0; }
          }
        } catch {
          if (root === chosen) folder.offline = true;
          else skipped++;
        }
        await Promise.all(batch);
      }
    }
    const tracks = Array.from(index.values(), ({ song, folderId, file }) => ({
      song, folderId, format: path.extname(file).slice(1).toUpperCase(),
    }));
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    tracks.sort((a, b) => collator.compare(a.song.title, b.song.title) || a.song.id.localeCompare(b.song.id));
    this.index = index;
    return this.snapshot = { folders, tracks, skipped, truncated };
  }

  private async find(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) return;
    if (!this.snapshot) await this.catalog();
    return this.index.get(id);
  }

  async alignmentSong(id: string): Promise<Song | undefined> {
    return (await this.find(id))?.song;
  }

  // Main process only. Use the same root permissions and revocation scope as
  // playback, including the user's choice to remove an inherited folder.
  async alignmentRecording(target: Song, signal: AbortSignal) {
    await this.catalog();
    if (this.updating || signal.aborted) return;
    for (const item of this.index.values()) {
      if (target.source === 'local' ? item.song.id !== target.id :
          !item.tagged || !sameRecording(target, item.song, item.codes)) continue;
      const info = await lstat(item.file).catch(() => undefined);
      if (!info || !sameFile(item.info, info) || path.dirname(await realpath(item.file)) !== item.root ||
          this.updating || this.index.get(item.song.id) !== item || signal.aborted) continue;
      const scope = this.scopes.get(item.folderId) ?? new AbortController();
      this.scopes.set(item.folderId, scope);
      return { file: item.file, revoked: scope.signal };
    }
  }

  async stream(id: string): Promise<string | undefined> {
    const item = await this.find(id);
    if (!item || !sameFile(item.info, await lstat(item.file)) || this.index.get(id) !== item) return;
    const now = Date.now();
    for (const [key, entry] of this.grants) {
      if (entry.until <= now || this.grants.size >= 32) this.grants.delete(key);
    }
    const grant = randomUUID();
    this.grants.set(grant, { item, until: now + 4 * 60 * 60_000 });
    return prefix + grant;
  }

  async response(grant: string, request: Request): Promise<Response> {
    const current = this.grants.get(grant);
    if (!current || request.url !== prefix + grant || request.method !== 'GET' || current.until <= Date.now()) return missing();
    const { item } = current;
    if (!this.index.has(item.song.id)) return missing();
    const controller = this.scopes.get(item.folderId) ?? new AbortController();
    this.scopes.set(item.folderId, controller);
    return recordingResponse(request, item, controller.signal);
  }

  private async picture(item: FileItem) {
    if (this.reads >= 3) await new Promise<void>(resolve => this.waiting.push(resolve));
    this.reads++;
    try {
      if (!this.index.has(item.song.id)) return;
      const { common } = await metadata(item.file, item.root, item.info, true);
      const data = common.picture?.[0]?.data;
      if (data && data.length <= 5 * 1024 * 1024) return data;
    } finally { this.reads--; this.waiting.shift()?.(); }
  }

  async artwork(id: string, request: Request): Promise<Response> {
    if (request.method !== 'GET' || request.url !== 'app://player/library-art/' + id) return missing();
    try {
      const item = await this.find(id);
      if (!item || request.signal.aborted) return missing();
      let task = this.pictures.get(id);
      if (!task) {
        task = this.picture(item).finally(() => this.pictures.delete(id));
        this.pictures.set(id, task);
      }
      const data = await task;
      if (!data || request.signal.aborted || !this.index.has(id)) return missing();
      const mime = data[0] === 255 && data[1] === 216 && data[2] === 255 ? 'image/jpeg'
        : data[0] === 137 && data[1] === 80 && data[2] === 78 && data[3] === 71 ? 'image/png' : undefined;
      if (mime) return new Response(new Uint8Array(data), { headers: {
        'Content-Type': mime, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      } });
    } catch { /* Missing artwork uses the normal player fallback. */ }
    return missing();
  }

  async lyrics(id: string): Promise<Lyrics> {
    const empty = { primary: '', translated: '' };
    const item = await this.find(id);
    if (!item) return empty;
    // Only a same-stem, adjacent LRC file is eligible.
    const file = item.file.slice(0, -path.extname(item.file).length) + '.lrc';
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1 || info.size > 240_000 || path.dirname(await realpath(file)) !== item.root) return empty;
      const handle = await open(file, 'r');
      try {
        if (!sameFile(info, await handle.stat())) return empty;
        const primary = (await handle.readFile('utf8')).replace(/^\uFEFF/, '');
        if (this.index.has(id) && /\[\d{1,3}:\d{2}/.test(primary)) return { primary, translated: '' };
      } finally { await handle.close(); }
    } catch { /* Local files need not have lyrics. */ }
    return empty;
  }
}
