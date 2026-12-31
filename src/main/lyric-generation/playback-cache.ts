import type { IncomingMessage } from 'node:http';
import type { ResolvedAudio, Song } from '../../shared/contracts.js';
import { extensionByType } from '../audio-content-type.js';

const maxBytes = 24 * 1024 * 1024;
const lifetime = 10 * 60_000;
export interface AudioCopy { bytes: Buffer; extension: string; revoked?: AbortSignal }
type Capture = (chunk?: Buffer) => void;

// A single short-lived, in-memory copy of an explicitly downloadable response.
// No playback request is started, delayed, replayed, or written to disk here.
export class PlaybackAudioCache {
  private ready?: AudioCopy & { key: string; until: number };
  private pending?: { key: symbol; bytes: Buffer; offset: number };
  private expiry?: NodeJS.Timeout;

  private key(song: Song) {
    return JSON.stringify([song.source, song.id, song.title, song.artist, song.album, song.durationMs]);
  }

  get(song: Song): AudioCopy | undefined {
    if (this.ready && (this.ready.revoked?.aborted || this.ready.until <= Date.now())) this.clear();
    if (this.ready?.key === this.key(song)) return this.ready;
  }

  clear() {
    clearTimeout(this.expiry);
    this.pending = this.ready = undefined;
  }

  capture(
    song: Song, media: ResolvedAudio, incoming: IncomingMessage, type: string, signal: AbortSignal, revoked?: AbortSignal,
  ): Capture | undefined {
    if (media.downloadAllowed !== true || signal.aborted || revoked?.aborted) return;
    const extension = extensionByType.get(type);
    const size = Number(incoming.headers['content-length']);
    const range = incoming.headers['content-range'];
    if (!extension || !Number.isSafeInteger(size) || size <= 0 || size > maxBytes ||
        (incoming.statusCode === 200 ? range !== undefined :
          incoming.statusCode !== 206 || range !== 'bytes 0-' + (size - 1) + '/' + size)) return;
    this.clear();
    // Old playback streams keep only this small identity, never the next
    // response's buffer or a displaced allocation after a seek.
    const key = Symbol();
    this.pending = { key, bytes: Buffer.allocUnsafe(size), offset: 0 };
    const until = Date.now() + lifetime;
    this.expiry = setTimeout(() => this.clear(), lifetime);
    this.expiry.unref();
    const cancel = () => {
      if (this.pending?.key === key) this.clear();
    };
    incoming.once('close', () => { if (!incoming.complete) cancel(); });
    return chunk => {
      const entry = this.pending;
      if (!entry || entry.key !== key) return;
      const { bytes } = entry;
      if (signal.aborted || revoked?.aborted || (chunk && entry.offset + chunk.length > size)) return cancel();
      if (chunk) {
        chunk.copy(bytes, entry.offset);
        entry.offset += chunk.length;
      } else {
        if (!incoming.complete || entry.offset !== size) return cancel();
        this.pending = undefined;
        this.ready = { key: this.key(song), bytes, extension, until, revoked };
      }
    };
  }
}
