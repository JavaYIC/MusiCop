import { audioContentType } from './audio-content-type.js';
import { addAbortSignal } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { anonymousUrl } from './lx-http.js';
import { openPublicHttps } from './public-https.js';

export type MediaProbeResult = import('../shared/source-diagnostics.js').MediaVerdict;
const prefixBytes = 8192;

// A narrowly scoped second check for ambiguous album metadata. Require a
// complete MPEG-1 Layer III CBR header with byte and frame counts, followed by
// a LAME gapless tag. Never infer duration from the nominal bitrate alone.
function matchesCatalogMp3(frame: Buffer, bodyBytes: number, referenceBytes: number, expectedMs: number): boolean {
  if (frame.length < 4 || frame[0] !== 255 || (frame[1] & 0xfe) !== 0xfa || frame[2] >> 4 !== 14) return false;
  const rate = [44100, 48000, 32000][(frame[2] >> 2) & 3];
  const side = frame[3] >> 6 === 3 ? 17 : 32;
  const info = 4 + (frame[1] & 1 ? 0 : 2) + side;
  // Flags 15 include frame count, byte count, 100-byte TOC and quality.
  const lame = info + 120;
  if (!rate || frame.length < lame + 24 || frame.toString('latin1', info, info + 4) !== 'Info' ||
      frame.readUInt32BE(info + 4) !== 15 || frame.toString('latin1', lame, lame + 4) !== 'LAME') return false;
  const frames = frame.readUInt32BE(info + 8);
  const bytes = frame.readUInt32BE(info + 12);
  // The container may include a trailing ID3v1 tag. The independent catalogue
  // size must fit the same payload with at most one small tag of overhead.
  if (!frames || !bytes || (bodyBytes !== bytes && bodyBytes !== bytes + 128) ||
      !Number.isSafeInteger(referenceBytes) || referenceBytes < bytes || referenceBytes > bytes + 128) return false;
  const trim = frame.readUIntBE(lame + 21, 3);
  const delay = trim >> 12, padding = trim & 4095;
  if (!delay || delay > 1152 || padding > 2304) return false;
  // The byte count includes the Info frame itself. Allow for frame padding.
  const cbrBytes = (frames + 1) * 1152 * (320000 / 8) / rate;
  const contentMs = (frames * 1152 - delay - padding) * 1000 / rate;
  return Math.abs(contentMs - expectedMs) <= 5 && Math.abs(bytes - cbrBytes) <= 2;
}

// A successful probe is only a prerequisite for playback. The audio element
// still validates the actual duration and handles truncated transfers.
function inspect(data: Buffer, total: number | undefined, expectedMs: number, referenceMp3Bytes?: number): MediaProbeResult {
  const at = (offset: number, text: string) => data.toString('latin1', offset, offset + text.length) === text;
  const duration = (ms: number): MediaProbeResult => {
    if (!ms || !expectedMs) return 'ok';
    const tolerance = Math.max(2500, expectedMs * 0.02);
    if (ms < expectedMs - tolerance) return 'short-media';
    return ms > expectedMs + tolerance ? 'invalid-media' : 'ok';
  };
  if (data.length < 12) return 'invalid-media';
  if (referenceMp3Bytes !== undefined && !at(0, 'ID3')) return 'invalid-media';
  if (at(0, 'fLaC')) {
    if (data.length < 42 || (data[4] & 127) !== 0 || data.readUIntBE(5, 3) !== 34) return 'invalid-media';
    const hz = data.readUIntBE(18, 3) >>> 4;
    const samples = data.readUIntBE(21, 5) % 2 ** 36;
    return hz ? duration(1000 * samples / hz) : 'invalid-media';
  }
  if (at(0, 'RIFF') && at(8, 'WAVE') && at(12, 'fmt ') && data.length >= 44) {
    const rate = data.readUInt32LE(28);
    if (!rate) return 'invalid-media';
    return at(36, 'data') ? duration(1000 * data.readUInt32LE(40) / rate) : 'ok';
  }
  if (at(4, 'ftyp') && data.length >= 16 && data.readUInt32BE(0) >= 16 &&
      /^(?:M4A |mp4[12]|iso[m2-9]|dash|qt  )$/.test(data.toString('latin1', 8, 12))) {
    // Fast-start MP4 usually puts the movie header near the start. When the
    // moov box comes last, leave duration checking to the player.
    const movie = data.indexOf('moov', 4, 'latin1');
    const header = movie + 8;
    if (movie < 0 || !at(header, 'mvhd')) return 'ok';
    const wide = data[header + 4] === 1;
    const offset = header + (wide ? 24 : 16);
    if (offset + (wide ? 12 : 8) > data.length) return 'ok';
    const hz = data.readUInt32BE(offset);
    const ticks = wide ? Number(data.readBigUInt64BE(offset + 4)) : data.readUInt32BE(offset + 4);
    return hz && Number.isSafeInteger(ticks) && ticks !== 0xffffffff ? duration(1000 * ticks / hz) : 'ok';
  }
  if (at(0, 'OggS') && data[4] === 0 && data.length > 27 && data[26] > 0) return 'ok';
  if (data.readUInt32BE(0) === 0x1a45dfa3 && data.includes('webm')) return 'ok';

  let offset = 0;
  if (at(0, 'ID3')) {
    if (data[3] < 2 || data[3] > 4 || data[4] === 255) return 'invalid-media';
    let size = 0;
    for (const byte of data.subarray(6, 10)) {
      if (byte > 127) return 'invalid-media';
      size = size * 128 + byte;
    }
    offset = 10 + size + (data[3] === 4 && (data[5] & 16) ? 10 : 0);
    if (total !== undefined && offset + 4 > total) return 'invalid-media';
    // Large embedded artwork can fill the entire prefix.
    if (offset + 4 > data.length) return referenceMp3Bytes === undefined && data.length === prefixBytes ? 'ok' : 'invalid-media';
  }
  const frame = data.subarray(offset);
  if (referenceMp3Bytes !== undefined) {
    return total !== undefined && matchesCatalogMp3(frame, total - offset, referenceMp3Bytes, expectedMs)
      ? 'ok' : 'invalid-media';
  }
  if (frame[0] !== 255 || (frame[1] & 0xe0) !== 0xe0) return 'invalid-media';
  if ((frame[1] & 0xf6) === 0xf0) {
    const adtsLength = ((frame[3] & 3) << 11) | (frame[4] << 3) | (frame[5] >> 5);
    return frame.length >= 7 && adtsLength > 7 && ((frame[2] >> 2) & 15) < 13 ? 'ok' : 'invalid-media';
  }

  const version = (frame[1] >> 3) & 3;
  const layer = (frame[1] >> 1) & 3;
  const bitrate = frame[2] >> 4;
  const rate = (frame[2] >> 2) & 3;
  if (version === 1 || !layer || bitrate === 0 || bitrate === 15 || rate === 3) return 'invalid-media';
  if (layer === 1) {
    const mono = (frame[3] >> 6) === 3;
    const side = version === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
    const xing = offset + 4 + (frame[1] & 1 ? 0 : 2) + side;
    if ((at(xing, 'Xing') || at(xing, 'Info')) && data.length >= xing + 12 && (data[xing + 7] & 1)) {
      const hz = [44100, 48000, 32000][rate] / (version === 3 ? 1 : version === 2 ? 2 : 4);
      return duration(1000 * data.readUInt32BE(xing + 8) * (version === 3 ? 1152 : 576) / hz);
    }
  }
  // Without a frame count, only reject files too small even at the minimum
  // bitrate for this MPEG version. Never extrapolate from a single VBR frame.
  const minBytesPerMs = version === 3 ? 4 : 1;
  return total !== undefined && (total - offset) / minBytesPerMs < expectedMs * 0.9 ? 'short-media' : 'ok';
}

async function check(response: IncomingMessage, url: URL, expectedMs: number, consumed?: Buffer[],
  maxBytes?: number, referenceMp3Bytes?: number): Promise<MediaProbeResult> {
  const status = response.statusCode ?? 0;
  if ((status >= 300 && status < 400) || status === 401 || status === 403 || status === 451) return 'blocked';
  if (status === 429) return 'rate-limit';
  if (status !== 200 && status !== 206) return status >= 500 ? 'network' : 'invalid-media';
  if (!audioContentType(response, url)) return 'invalid-media';

  const length = response.headers['content-length'];
  let total = length === undefined ? undefined : Number(length);
  let need = total;
  if (status === 206) {
    const range = /^bytes 0-(\d+)\/(\d+|\*)$/i.exec(response.headers['content-range'] ?? '');
    if (!range) return 'invalid-media';
    need = Number(range[1]) + 1;
    if (!Number.isSafeInteger(need) || (total !== undefined && total !== need)) return 'invalid-media';
    total = range[2] === '*' ? undefined : Number(range[2]);
    if (total !== undefined && total < need) return 'invalid-media';
  }
  if (total !== undefined && (!Number.isSafeInteger(total) || total <= 0)) return 'invalid-media';
  // A short 206 can end before handoff. Enforce the full size here, or the
  // advertised range size as a lower bound when the total is unknown.
  const declared = total ?? need;
  if (maxBytes !== undefined && declared !== undefined && declared > maxBytes) return 'invalid-media';
  const buffer = Buffer.alloc(prefixBytes);
  let used = 0;
  for await (const chunk of response.iterator({ destroyOnReturn: !consumed })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    // The last TCP read may extend past the inspection window. Replay every
    // consumed byte or the first frames will be missing from the player.
    consumed?.push(bytes);
    used += bytes.copy(buffer, used, 0, prefixBytes - used);
    if (used === prefixBytes) break; // A 200 response may ignore Range.
  }
  if (need !== undefined && used !== Math.min(need, prefixBytes)) {
    return consumed && used < need ? 'network' : 'invalid-media';
  }
  return inspect(buffer.subarray(0, used), total ?? (status === 200 && used < prefixBytes ? used : undefined),
    expectedMs, referenceMp3Bytes);
}

export async function probeMedia(url: URL, expectedMs: number, signal: AbortSignal,
  options: { open?: typeof openPublicHttps; timeoutMs?: number; maxBytes?: number; referenceMp3Bytes?: number;
    onGone?(): void; onStream?(response: IncomingMessage, consumed: Buffer[]): void } = {}): Promise<MediaProbeResult> {
  if (signal.aborted) return 'cancelled';
  const target = anonymousUrl(url.href);
  if (!target) return 'blocked';
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 2000);
  const combined = AbortSignal.any([signal, timeout]);
  // An approved response outlives the resolver. Detach only the probe's
  // cancellation and deadline after all the ordinary checks have passed.
  const scope = new AbortController();
  const cancel = () => scope.abort(combined.reason);
  combined.addEventListener('abort', cancel, { once: true });
  const consumed = options.onStream ? [] as Buffer[] : undefined;
  let response: IncomingMessage | undefined;
  try {
    response = await (options.open ?? openPublicHttps)(target, {
      signal: scope.signal, range: consumed ? 'bytes=0-' : 'bytes=0-' + (prefixBytes - 1), media: true,
      ...(consumed ? { backup: true } : {}),
    });
    combined.throwIfAborted();
    if (response.statusCode === 410) options.onGone?.();
    const result = await check(addAbortSignal(scope.signal, response), target, expectedMs, consumed,
      options.maxBytes, options.referenceMp3Bytes);
    combined.throwIfAborted();
    if (result === 'ok' && consumed) {
      if (response.errored || response.aborted || (response.destroyed && !response.readableEnded)) return 'network';
      if (!response.readableEnded) {
        options.onStream!(response, consumed);
        response = undefined;
      }
    }
    return result;
  } catch (error) {
    if (signal.aborted) return 'cancelled';
    if (timeout.aborted) return 'timeout';
    return (error as NodeJS.ErrnoException)?.code === 'ERR_RESTRICTED_ADDRESS' ? 'blocked' : 'network';
  } finally {
    combined.removeEventListener('abort', cancel);
    response?.destroy();
  }
}
