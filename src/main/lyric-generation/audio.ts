import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Song } from '../../shared/contracts.js';
import { generationAudioExtensions, type GenerationInput } from '../../shared/lyric-generation.js';
import { neteaseCdnUrl } from '../../shared/netease-stream.js';
import { audioContentType, extensionByType } from '../audio-content-type.js';
import { isPodcastDownloadUrl } from '../media-proxy.js';
import { openPublicHttps } from '../public-https.js';
import type { AudioCopy } from './playback-cache.js';
import { sameSelection } from './recording.js';

const limit = 128 * 1024 * 1024;
interface Download { url: URL; revoked?: AbortSignal }
interface Official extends Download { bytes: number; digest: string }
interface Recording { file: string; revoked?: AbortSignal }
export interface AlignmentSources {
  song(input: GenerationInput): Promise<Song | undefined>;
  local(song: Song, signal: AbortSignal): Promise<Recording | undefined>;
  cached(song: Song): AudioCopy | undefined;
  official(song: Song, signal: AbortSignal): Promise<Official | undefined>;
  alternate(song: Song, signal: AbortSignal): Promise<Download | undefined>;
}
export interface Candidate extends Recording {
  method: 'local' | 'cache' | 'online' | 'file';
  song?: Song;
}

// Only an explicit public download response for the original ID is eligible.
// The same signed MP3 host/path rules as the program download endpoint apply.
export function officialAlignmentGrant(id: string, row: unknown): Official | undefined {
  const value = Array.isArray(row) && row.length === 1 ? row[0] : row;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const item = value as Record<string, unknown>;
  if (!/^[1-9]\d{0,19}$/.test(id) || (item.id !== id && !(Number.isSafeInteger(item.id) && String(item.id) === id)) ||
      item.code !== 200 || item.fee !== 0 || item.freeTrialInfo || item.preview || item.trial || item.noDownload ||
      item.canDownload === false || item.downloadable === false || item.isPaid || item.type !== 'mp3' ||
      typeof item.size !== 'number' || !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > limit ||
      typeof item.md5 !== 'string' || !/^[a-f0-9]{32}$/i.test(item.md5)) return;
  const url = neteaseCdnUrl(item.url);
  if (url && isPodcastDownloadUrl(url)) return { url, bytes: item.size, digest: item.md5.toLowerCase() };
}

function destination(dir: string, extension?: string): string {
  if (!extension || !generationAudioExtensions.includes(extension.slice(1))) throw new Error('Unsupported media');
  return path.join(dir, 'recording' + extension);
}

// The stream is not passed to Python. Verify the complete, bounded body and
// official size/checksum first. Redirects and fractional responses fail closed.
async function download(dir: string, grant: Official | Download, signal: AbortSignal) {
  const official = 'bytes' in grant ? grant : undefined;
  const response = await openPublicHttps(grant.url, { signal, media: true, podcastDownload: !!official });
  try {
    const size = Number(response.headers['content-length']);
    const type = audioContentType(response, grant.url);
    if (response.statusCode !== 200 || response.headers['content-range'] || !type ||
        !Number.isSafeInteger(size) || size <= 0 || size > limit ||
        (official && (size !== official.bytes || type !== 'audio/mpeg'))) return;
    const file = destination(dir, extensionByType.get(type));
    const digest = official && createHash('md5');
    let received = 0;
    const verify = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (received > size) return done(new Error('Unexpected length'));
        digest?.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(response, verify, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
    if (response.complete && received === size && (!official || digest?.digest('hex') === official.digest)) return file;
  } finally { response.destroy(); }
}

export function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    if (signal.aborted) cancel();
  });
}

// The generator owns temporary files until its consumer finishes SOFA, rejects
// the candidate, cancels or quits. Never remove a user-selected recording.
export async function* recordings(
  sources: AlignmentSources, input: GenerationInput, signal: AbortSignal, loading: () => void,
): AsyncGenerator<Candidate> {
  const song = await cancellable(sources.song(input), signal);
  if (!song || !sameSelection(input, song)) return;
  const local = await cancellable(sources.local(song, signal), signal).catch(() => undefined);
  signal.throwIfAborted();
  if (local) yield { ...local, method: 'local', song };
  if (song.source !== 'netease') return;
  for (const kind of ['cached', 'official', 'alternate'] as const) {
    signal.throwIfAborted();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    let media: AudioCopy | Download | Official | undefined;
    if (kind === 'cached') media = sources.cached(song);
    else {
      loading();
      media = await cancellable(sources[kind](song, deadline), deadline).catch(() => undefined);
    }
    signal.throwIfAborted();
    if (!media || media.revoked?.aborted) continue;
    const reading = media.revoked ? AbortSignal.any([deadline, media.revoked]) : deadline;
    const base = path.resolve(tmpdir());
    const dir = await mkdtemp(path.join(base, 'musicop-align-'));
    try {
      let file: string | undefined;
      if ('url' in media) file = await download(dir, media, reading).catch(() => undefined);
      else {
        file = destination(dir, media.extension);
        await writeFile(file, media.bytes, { flag: 'wx', mode: 0o600, signal: reading });
      }
      if (file && !reading.aborted) {
        yield { file, song, method: kind === 'cached' ? 'cache' : 'online', revoked: media.revoked };
      }
    } finally {
      if (path.dirname(dir) === base && /^musicop-align-[\da-z]{6}$/i.test(path.basename(dir))) {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }
}
