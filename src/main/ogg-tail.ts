import type { IncomingMessage } from 'node:http';
import { audioContentType } from './audio-content-type.js';
import { openPublicHttps } from './public-https.js';
import { anonymousUrl } from './lx-http.js';
import { kuwoMediaUrl } from '../shared/kuwo-catalog.js';

// Chromium reads the final Ogg granule to determine duration. Its open-ended
// read starts 64 KiB before EOF rounded down to a 32 KiB block boundary.
const block = 32 * 1024;
const capacity = 3 * block;

interface Suffix {
  bytes: Buffer;
  total: number;
  etag: string;
  type: string;
}

function strongTag(response: IncomingMessage) {
  const tag = response.headers.etag;
  return tag && /^"[^"\r\n]{1,256}"$/.test(tag) ? tag : undefined;
}

// Only a Vorbis identification page and the final page of that very same
// logical stream can establish a sample-accurate duration. Reject chained,
// truncated, continued-only and unknown-granule endings.
export function matchesVorbis(head: Buffer, suffix: Buffer, durationMs: number): boolean {
  if (head.length < 58 || head.toString('latin1', 0, 4) !== 'OggS' || head[4] !== 0 || head[5] !== 2 ||
      head.readBigUInt64LE(6) !== 0n || head.readUInt32LE(18) !== 0 || head[26] !== 1 || head[27] !== 30 ||
      head[28] !== 1 || head.toString('latin1', 29, 35) !== 'vorbis' || head.readUInt32LE(35) !== 0 ||
      ![1, 2].includes(head[39]) || head[57] !== 1) return false;
  const hz = head.readUInt32LE(40);
  if (![32000, 44100, 48000, 88200, 96000].includes(hz) || !Number.isSafeInteger(durationMs) || durationMs <= 0) return false;
  const offset = suffix.lastIndexOf('OggS');
  if (offset < 0 || offset + 27 > suffix.length) return false;
  const end = suffix.subarray(offset);
  const count = end[26];
  if (end[4] !== 0 || (end[5] !== 4 && end[5] !== 5) || end.readUInt32LE(14) !== head.readUInt32LE(14) ||
      !end.readUInt32LE(18) || !count || end.length < 27 + count || end[26 + count] === 255) return false;
  let size = 27 + count;
  for (let i = 0; i < count; i++) size += end[27 + i];
  if (size !== end.length) return false;
  const samples = Number(end.readBigUInt64LE(6));
  return Number.isSafeInteger(samples) && samples > 0 && Math.abs(samples * 1000 / hz - durationMs) <= 1;
}

async function readSuffix(url: URL, signal: AbortSignal, maxBytes: number): Promise<Suffix | undefined> {
  const response = await openPublicHttps(url, { signal, media: true, backup: true, range: 'bytes=-' + capacity });
  try {
    const etag = strongTag(response);
    const type = audioContentType(response, url);
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers['content-range'] ?? '');
    if (response.statusCode !== 206 || !match || !etag || !type || response.headers['content-encoding']) return;
    const total = Number(match[3]);
    if (!Number.isSafeInteger(total) || total <= capacity || total > maxBytes ||
        +match[1] !== total - capacity || +match[2] !== total - 1 ||
        Number(response.headers['content-length']) !== capacity) return;
    const bytes = Buffer.alloc(capacity);
    let used = 0;
    for await (const part of response) {
      if (signal.aborted || !Buffer.isBuffer(part) || used + part.length > capacity) return;
      used += part.copy(bytes, used);
    }
    if (used === capacity) return { bytes, total, etag, type };
  } finally {
    response.destroy();
  }
}

// A suffix is never playable by itself. Only a successful ordinary probe of
// the same entity may claim it. An exact tail read gets a brief opportunity
// to finish; ordinary seeks never wait for an unrelated speculative read.
export class OggTail {
  private readonly scope = new AbortController();
  private readonly ready: Promise<void>;
  private data?: Suffix;

  static start(url: URL, maxBytes: number): OggTail | undefined {
    if (!/\.ogg$/i.test(url.pathname) || kuwoMediaUrl(url.href)?.href !== url.href || !anonymousUrl(url.href)) return;
    return new OggTail(url, maxBytes);
  }

  private constructor(readonly url: URL, maxBytes: number) {
    const signal = AbortSignal.any([this.scope.signal, AbortSignal.timeout(2000)]);
    this.ready = readSuffix(url, signal, maxBytes).then(data => {
      if (!signal.aborted) this.data = data;
    }, () => { /* Optional acceleration never overrides the original stream. */ });
  }

  cancel(): void {
    this.scope.abort();
    this.data = undefined;
  }

  private entity(head: IncomingMessage) {
    const etag = strongTag(head);
    const type = audioContentType(head, this.url);
    const total = Number(head.statusCode === 200 ? head.headers['content-length'] :
      /^bytes 0-\d+\/(\d+)$/.exec(head.headers['content-range'] ?? '')?.[1]);
    if (!etag || !type || !Number.isSafeInteger(total) || total <= capacity || head.headers['content-encoding']) return;
    return { etag, type, total };
  }

  // Share the existing suffix request with the player. Neither a partial
  // download from a different entity nor a weak validator can authorize it.
  async verify(head: IncomingMessage, prefix: Buffer[], durationMs: number): Promise<boolean> {
    const entity = this.entity(head);
    if (!entity || entity.type !== 'audio/ogg') return false;
    await this.ready;
    const data = this.data;
    return !!data && data.etag === entity.etag && data.type === entity.type && data.total === entity.total &&
      matchesVorbis(Buffer.concat(prefix, 58), data.bytes, durationMs);
  }

  bind(head: IncomingMessage): ((range: string) => Promise<Response | undefined>) | undefined {
    const entity = this.entity(head);
    if (!entity) return;
    const { etag, type, total } = entity;
    const boundary = (Math.floor(total / block) - 2) * block;
    let used = false;
    let followUp: number | undefined;
    return async range => {
      const offset = Number(/^bytes=(\d+)-$/.exec(range)?.[1]);
      if (!Number.isSafeInteger(offset) || offset < total - capacity || offset >= total) return;
      // Chromium may ask for the final partial block separately, interleaved
      // with a seek back to the start. Reserve each slice before any await.
      if (used && offset !== followUp) return;
      used = true;
      followUp = undefined;
      if (!this.data && !this.scope.signal.aborted) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([this.ready, new Promise<void>(resolve => { timer = setTimeout(resolve, 100); })]);
        } finally {
          clearTimeout(timer);
        }
      }
      const data = this.data;
      if (!data || data.etag !== etag || data.type !== type || data.total !== total) {
        this.cancel();
        return;
      }
      if (offset === boundary && offset + 2 * block < total) followUp = offset + 2 * block;
      else this.data = undefined;
      return new Response(Uint8Array.from(data.bytes.subarray(offset - (total - capacity))), {
        status: 206,
        headers: {
          'Content-Type': type, 'Accept-Ranges': 'bytes',
          'Content-Length': String(total - offset),
          'Content-Range': 'bytes ' + offset + '-' + (total - 1) + '/' + total,
          'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
        },
      });
    };
  }
}
