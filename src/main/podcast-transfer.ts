import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { audioContentType } from './audio-content-type.js';
import { cleanEpisode, discardPart, prepareFile, publishFile, type DownloadJob } from './podcast-files.js';
import { PodcastError, type EpisodeGrant } from './podcast-grant.js';
import { isPodcastDownloadUrl } from './media-proxy.js';
import { openPublicHttps } from './public-https.js';

export type FetchEpisode = (url: URL, options: { podcastDownload: true; range?: string; signal: AbortSignal }) =>
  Promise<IncomingMessage>;

function rangeStart(response: IncomingMessage, grant: EpisodeGrant, offset: number) {
  const { statusCode, headers } = response;
  if (statusCode === 429 || statusCode === 406) throw new PodcastError('busy');
  if (statusCode === 403 || statusCode === 401) throw new PodcastError('restricted');
  if (statusCode !== 200 && statusCode !== 206) throw new PodcastError('network');
  if (audioContentType(response, grant.url) !== 'audio/mpeg' ||
      (headers['content-encoding'] && headers['content-encoding'] !== 'identity')) throw new PodcastError('integrity');
  const start = statusCode === 206 ? offset : 0;
  const expectedRange = 'bytes ' + start + '-' + (grant.bytes - 1) + '/' + grant.bytes;
  if ((statusCode === 206 ? headers['content-range'] !== expectedRange : !!headers['content-range']) ||
      (headers['content-length'] !== undefined && headers['content-length'] !== String(grant.bytes - start))) {
    throw new PodcastError('integrity');
  }
  return start;
}

async function transfer(job: DownloadJob, grant: EpisodeGrant, file: FileHandle, signal: AbortSignal,
  fetchAudio: FetchEpisode, progress: () => void) {
  const range = job.received ? 'bytes=' + job.received + '-' : undefined;
  const response = await fetchAudio(grant.url, { podcastDownload: true, range, signal });
  try {
    signal.throwIfAborted();
    const start = rangeStart(response, grant, job.received);
    // Some CDNs ignore Range and return a full 200. Never append that to a partial file.
    if (start !== job.received) {
      await file.truncate(0);
      job.received = 0;
      progress();
    }
    for await (const chunk of response) {
      signal.throwIfAborted();
      const data = Buffer.from(chunk);
      if (job.received + data.length > job.total) throw new PodcastError('integrity');
      let offset = 0;
      while (offset < data.length) {
        const { bytesWritten } = await file.write(data, offset, data.length - offset, job.received);
        if (!bytesWritten) throw new PodcastError('storage');
        job.received += bytesWritten;
        offset += bytesWritten;
      }
      progress();
    }
    if (job.received !== job.total) throw new PodcastError('network');
  } finally { response.destroy(); }
}

async function verify(file: FileHandle, grant: EpisodeGrant, signal: AbortSignal) {
  const info = await file.stat();
  if (info.nlink !== 1 || info.size !== grant.bytes) throw new PodcastError('integrity');
  // Read back the entire file, including any earlier partial data. Compare
  // the provider's checksum for file integrity, not as a source of authority.
  const hash = createHash('md5');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  for (let pos = 0; pos < info.size;) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, info.size - pos), pos);
    if (!bytesRead) throw new PodcastError('integrity');
    hash.update(buffer.subarray(0, bytesRead));
    pos += bytesRead;
  }
  if (hash.digest('hex') !== grant.digest) throw new PodcastError('integrity');
  const { parseStream } = await import('music-metadata');
  const stream = file.createReadStream({ autoClose: false, start: 0, signal });
  try {
    const { format } = await parseStream(stream, { mimeType: 'audio/mpeg', size: info.size },
      { duration: true, skipCovers: true });
    const ms = grant.episode.durationMs;
    if (!format.duration || !Number.isFinite(format.duration) || format.hasVideo ||
        format.container !== 'MPEG' || !format.codec?.includes('Layer 3') ||
        Math.abs(format.duration * 1000 - ms) > Math.min(6000, Math.max(1500, ms * 0.002))) {
      throw new PodcastError('integrity');
    }
  } catch { throw new PodcastError('integrity'); }
  finally { stream.destroy(); }
  return info;
}

export async function saveEpisode(job: DownloadJob, grant: EpisodeGrant, signal: AbortSignal,
  checkpoint: () => Promise<void>, progress: () => void, fetchAudio: FetchEpisode = openPublicHttps) {
  if (!isPodcastDownloadUrl(grant.url)) throw new PodcastError('unsafe');
  if (grant.episode.id !== job.episode.id || grant.episode.radioId !== job.episode.radioId ||
      grant.episode.programId !== job.episode.programId) throw new PodcastError('changed');
  if (!job.part) job.episode = cleanEpisode(grant.episode);
  job.total = grant.bytes;
  const file = await prepareFile(job, grant.digest);
  try {
    job.status = 'downloading';
    await checkpoint();
    signal.throwIfAborted();
    if (job.received < job.total) await transfer(job, grant, file, signal, fetchAudio, progress);
    await file.sync();
    job.status = 'verifying';
    progress();
    signal.throwIfAborted();
    const info = await verify(file, grant, signal);
    await file.close();
    signal.throwIfAborted();
    await publishFile(job, info);
    job.status = 'completed';
  } catch (error) {
    await file.close().catch(() => {});
    if (!signal.aborted && error instanceof PodcastError && error.problem === 'integrity') await discardPart(job);
    throw error;
  }
}
