import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Song } from '../shared/contracts.js';
import { RecordingIndex, sameFile } from './recording-index.js';
export { sameFile };
import { audioTypes } from './audio-content-type.js';
import { localFolder } from './lyric-generation/sofa.js';

const prefix = 'app://player/local-recording/';
interface Grant {
  root: string;
  file: string;
  info: Stats;
  expires: number;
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
  private index?: RecordingIndex;
  private scope = new AbortController();

  constructor(private readonly directory: () => string | undefined) {}

  clear(): void {
    this.scope.abort();
    this.scope = new AbortController();
    this.grants.clear();
    this.index = undefined;
  }

  private library() {
    const configured = this.directory();
    const root = configured && localFolder(configured);
    if (!root) return;
    if (this.index?.root !== root) {
      this.clear();
      this.index = new RecordingIndex(root, this.scope.signal);
    }
    return this.index;
  }

  async warm(song?: Song, signal?: AbortSignal) {
    try {
      const library = this.library();
      if (song && signal) return !!await library?.find(song, signal);
      await library?.refresh();
    } catch { /* Offline library. */ }
    return false;
  }

  async resolve(song: Song, signal: AbortSignal): Promise<string | undefined> {
    try {
      if (signal.aborted) return;
      const library = this.library();
      if (!library) return;
      const { root } = library;
      const match = await library.find(song, signal);
      if (!match || signal.aborted) return;
      const { file, info } = match;
      if (path.dirname(await realpath(file)) !== root || !sameFile(info, await lstat(file)) ||
          signal.aborted || this.library() !== library) return;
      const id = randomUUID();
      const now = Date.now();
      for (const [k, grant] of this.grants) {
        if (grant.expires <= now || this.grants.size >= 32) this.grants.delete(k);
      }
      this.grants.set(id, { root, file, info, expires: now + 60 * 60_000 });
      return prefix + id;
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
