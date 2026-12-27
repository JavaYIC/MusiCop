import type { IncomingMessage } from 'node:http';
import { audioContentType } from './audio-content-type.js';
import { openPublicHttps } from './public-https.js';
import { anonymousUrl } from './lx-http.js';
import { kuwoMediaUrl } from '../shared/kuwo-catalog.js';

// Chromium reads the final Ogg granule to determine duration. Its open-ended
// read starts 64 KiB before EOF rounded down to a 32 KiB block boundary.
const capacity = 96 * 1024;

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

async function readSuffix(url: URL, signal: AbortSignal, maxBytes: number): Promise<Suffix | undefined> {
  const response = await openPublicHttps(url, { signal, media: true, range: 'bytes=-' + capacity });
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

  bind(head: IncomingMessage): ((range: string) => Promise<Response | undefined>) | undefined {
    const etag = strongTag(head);
    const type = audioContentType(head, this.url);
    const total = Number(head.statusCode === 200 ? head.headers['content-length'] :
      /^bytes 0-\d+\/(\d+)$/.exec(head.headers['content-range'] ?? '')?.[1]);
    if (!etag || !type || !Number.isSafeInteger(total) || total <= capacity || head.headers['content-encoding']) return;
    return async range => {
      const offset = Number(/^bytes=(\d+)-$/.exec(range)?.[1]);
      if (!Number.isSafeInteger(offset) || offset < total - capacity || offset >= total) return;
      if (!this.data && !this.scope.signal.aborted) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([this.ready, new Promise<void>(resolve => { timer = setTimeout(resolve, 48); })]);
        } finally {
          clearTimeout(timer);
        }
      }
      const data = this.data;
      if (!data || data.etag !== etag || data.type !== type || data.total !== total) return;
      this.data = undefined;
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
