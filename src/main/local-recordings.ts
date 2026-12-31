import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Song } from '../shared/contracts.js';
import { normalizeIsrc } from '../shared/recording.js';
import { audioTypes } from './audio-content-type.js';
import { localFolder, validAudioFile } from './lyric-generation/sofa.js';

const prefix = 'app://player/local-recording/';
interface Grant {
  root: string;
  file: string;
  info: Stats;
  expires: number;
}

function key(value?: string): string {
  return (value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function sameFile(a: Stats, b: Stats): boolean {
  return b.isFile() && b.nlink === 1 && a.dev === b.dev && a.ino === b.ino &&
    a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

// NetEase joins artist names with " / ". Windows filenames often use "、".
// Only translate the explicit list separator. Keep names like AC/DC intact.
function artistVariants(artist: string): string[] {
  const credits = artist.split(' / ');
  if (credits.length < 2 || credits.some(name => !name || name.includes('、'))) return [artist];
  return [artist, credits.join('、')];
}

async function matches(file: string, song: Song, artists: readonly string[]): Promise<boolean> {
  const { parseFile } = await import('music-metadata');
  const { common, format } = await parseFile(file, { skipCovers: true, duration: true });
  if (!format.duration || !Number.isFinite(format.duration) || format.hasVideo || format.hasAudio === false ||
      Math.abs(format.duration * 1000 - song.durationMs) > Math.min(1000, song.durationMs * 0.01)) return false;
  // Preserve version labels. A matching filename alone is never recording evidence.
  if (key(common.title) !== key(song.title) || !artists.includes(key(common.artist)) ||
      key(common.album) !== key(song.album)) return false;
  const expected = normalizeIsrc(song.isrc);
  return !expected || !common.isrc?.length || common.isrc.every(code => normalizeIsrc(code) === expected);
}

function rangeOf(range: string | null, size: number) {
  if (range === null) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(range);
  if (!match || (!match[1] && !Number(match[2]))) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start <= end) return { start, end };
}

/** Read-only, nonrecursive library. Only the main process can mint a grant. */
export class LocalRecordings {
  private readonly grants = new Map<string, Grant>();
  private scope = new AbortController();

  constructor(private readonly directory: () => string | undefined) {}

  clear(): void {
    this.scope.abort();
    this.scope = new AbortController();
    this.grants.clear();
  }

  async resolve(song: Song, signal: AbortSignal): Promise<string | undefined> {
    const scope = this.scope;
    const cancelled = () => signal.aborted || scope.signal.aborted;
    const title = key(song.title), artist = key(song.artist);
    if (cancelled() || !title || !artist || !key(song.album) ||
        !Number.isFinite(song.durationMs) || song.durationMs <= 0) return;
    const configured = this.directory();
    const root = configured && localFolder(configured);
    if (!configured || !root) return;
    const artists = artistVariants(artist);
    const names = artists.flatMap(name => [title + ' - ' + name, name + ' - ' + title]);
    names.push(title);
    try {
      // Song metadata is only a filter. Never build a path from a track title.
      const candidates: { file: string; rank: number }[] = [];
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (cancelled()) return;
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name);
        if (!Object.hasOwn(audioTypes, ext.toLowerCase())) continue;
        const stem = key(path.basename(entry.name, ext));
        const exact = names.indexOf(stem);
        const rank = exact < 0 ? names.indexOf(stem.replace(/\s+\(\d+\)$/u, '')) : exact;
        if (rank >= 0) candidates.push({ file: path.join(root, entry.name), rank: exact < 0 ? rank + names.length : rank });
      }
      candidates.sort((a, b) => a.rank - b.rank || a.file.localeCompare(b.file));
      for (const { file } of candidates.slice(0, 8)) {
        if (cancelled()) return;
        try {
          if (!await validAudioFile(file) || path.dirname(await realpath(file)) !== root) continue;
          const info = await lstat(file);
          if (!info.isFile() || info.nlink !== 1 || !await matches(file, song, artists) || !sameFile(info, await lstat(file))) continue;
          if (cancelled() || this.directory() !== configured || localFolder(configured) !== root) return;
          const id = randomUUID();
          const now = Date.now();
          for (const [k, grant] of this.grants) {
            if (grant.expires <= now || this.grants.size >= 32) this.grants.delete(k);
          }
          this.grants.set(id, { root, file, info, expires: now + 60 * 60_000 });
          return prefix + id;
        } catch { /* Another matching copy may still be valid. */ }
      }
    } catch { /* A missing or disconnected library must not prevent online playback. */ }
  }

  async response(id: string, request: Request): Promise<Response> {
    const grant = this.grants.get(id);
    const configured = this.directory();
    if (!grant || request.method !== 'GET' || request.url !== prefix + id || grant.expires <= Date.now() ||
        !configured || localFolder(configured) !== grant.root) return new Response(null, { status: 404 });
    return recordingResponse(request, grant, this.scope.signal);
  }
}

export async function recordingResponse(request: Request, { file, info, root }: Pick<Grant, 'file' | 'info' | 'root'>,
  scope: AbortSignal): Promise<Response> {
  const range = request.headers.get('range');
  const bounds = rangeOf(range, info.size);
  if (!bounds) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + info.size } });
  const { start, end } = bounds;
  const signal = AbortSignal.any([request.signal, scope]);
  let handle: FileHandle | undefined;
  try {
    if (!sameFile(info, await lstat(file)) || path.dirname(await realpath(file)) !== root) {
      return new Response(null, { status: 404 });
    }
    handle = await open(file, 'r');
    if (signal.aborted || !sameFile(info, await handle.stat())) return new Response(null, { status: 404 });
    const headers = new Headers({
      'Content-Type': audioTypes[path.extname(file).toLowerCase()],
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    });
    if (range) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + info.size);
    const stream = handle.createReadStream({ start, end, signal });
    const body = Readable.toWeb(stream) as unknown as ConstructorParameters<typeof Response>[0];
    const response = new Response(body, { headers, status: range ? 206 : 200 });
    handle = undefined; // The stream owns the descriptor, including cancellation.
    return response;
  } catch {
    return new Response(null, { status: 404 });
  } finally {
    await handle?.close().catch(() => {});
  }
}
