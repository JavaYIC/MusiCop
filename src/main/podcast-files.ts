import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { link, lstat, mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { downloadableEpisode, downloadProblems, type DownloadEpisode, type EpisodeDownload } from '../shared/podcast-downloads.js';
import { neteaseCdnUrl } from '../shared/netease-stream.js';
import { maxEpisodeBytes, PodcastError } from './podcast-grant.js';

export interface DownloadJob extends EpisodeDownload {
  root: string;
  part?: { nonce: string; identity: string; digest: string };
  saved?: { identity: string; mtime: number };
}

export const maxJobs = 2000;
const maxIndexBytes = 16 * 1024 * 1024;
const validRoot = (root: unknown): root is string => typeof root === 'string' && root.length <= 2048 &&
  path.isAbsolute(root) && path.normalize(root) === root && !/^[/\\]{2}/.test(root) &&
  !root.includes('\0') && (process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(root));
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const identity = (info: Stats) => [info.dev, info.ino, info.birthtimeMs].join(':');
const plain = (value: unknown, max = 240) => typeof value === 'string'
  ? value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, max) : '';
const size = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) &&
  value >= 0 && value <= maxEpisodeBytes;

export function cleanEpisode(input: unknown): DownloadEpisode {
  if (!downloadableEpisode(input) || !plain(input.title) || !plain(input.album)) throw new PodcastError('changed');
  const cover = neteaseCdnUrl(input.cover);
  // Never persist a signed URL or arbitrary fields supplied over IPC.
  return {
    id: input.id, radioId: input.radioId, programId: input.programId, source: 'podcast',
    title: plain(input.title), album: plain(input.album), artist: plain(input.artist),
    durationMs: Number.isSafeInteger(input.durationMs) && input.durationMs > 0 ? input.durationMs : 0,
    ...(cover && !cover.search && !cover.hash && cover.href.length <= 512 ? { cover: cover.href } : {}),
  };
}

function component(label: string, limit: number) {
  const safe = plain(label).normalize('NFC').replace(/[<>:"/\\|?*]/g, '_').replace(/^\.+/, '');
  const short = Array.from(safe).slice(0, limit).join('').replace(/[ .]+$/, '') || 'Podcast';
  return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[ .]|$)/i.test(short) ? '_' + short : short;
}

export function paths(job: DownloadJob) {
  const { album, radioId, title, programId } = job.episode;
  const root = path.join(job.root, component(album, 48) + ' [' + radioId + ']');
  const file = path.join(root, component(title, 96) + ' [' + programId + '].mp3');
  return { root, file, part: job.part && path.join(root, '.musicop-' + job.part.nonce + '.part') };
}

export async function checkedRoot(input: string) {
  if (!validRoot(input) || !(await lstat(input)).isDirectory() || await realpath(input) !== input) {
    throw new PodcastError('unsafe');
  }
  return input;
}

async function checkedFolder(job: DownloadJob, create = false) {
  await checkedRoot(job.root);
  const result = paths(job);
  if (create) await mkdir(result.root, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  await checkedRoot(result.root);
  return result;
}

async function inspect(file: string, expected?: string) {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || (expected && identity(info) !== expected) ||
      await realpath(file) !== file) throw new PodcastError('unsafe');
  return info;
}

export async function savedFile(job: DownloadJob) {
  if (!job.saved) throw new PodcastError('missing');
  const { file, root } = await checkedFolder(job);
  const info = await inspect(file, job.saved.identity);
  if (info.size !== job.total || info.mtimeMs !== job.saved.mtime) throw new PodcastError('missing');
  return { file, root, info };
}

export async function discardPart(job: DownloadJob) {
  if (!job.part) return;
  try {
    const { part } = await checkedFolder(job);
    await inspect(part!, job.part.identity);
    await unlink(part!);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  delete job.part;
  job.received = 0;
}

export async function prepareFile(job: DownloadJob, digest: string) {
  const { file, root, part } = await checkedFolder(job, true);
  if (await lstat(file).catch(error => { if (!isMissing(error)) throw error; })) throw new PodcastError('conflict');
  if (part && job.part) {
    const previous = await inspect(part, job.part.identity).catch(error => { if (!isMissing(error)) throw error; });
    if (previous && job.part.digest === digest && previous.size <= job.total) {
      const handle = await open(part, 'r+');
      try {
        const info = await handle.stat();
        if (info.nlink !== 1 || identity(info) !== job.part.identity || info.size !== previous.size) {
          throw new PodcastError('unsafe');
        }
        job.received = info.size;
        return handle;
      } catch (error) { await handle.close(); throw error; }
    }
    await discardPart(job);
  }
  const nonce = randomUUID();
  const filePath = path.join(root, '.musicop-' + nonce + '.part');
  const handle = await open(filePath, 'wx+', 0o600);
  try {
    const info = await handle.stat();
    await inspect(filePath, identity(info));
    job.part = { nonce, identity: identity(info), digest };
    job.received = 0;
    return handle;
  } catch (error) { await handle.close(); throw error; }
}

// link is atomic and fails if a file appeared during download. In contrast,
// rename can replace an unrelated recording on both Windows and macOS.
export async function publishFile(job: DownloadJob, verified: Stats) {
  const { file, part } = await checkedFolder(job);
  const current = await inspect(part!, job.part!.identity);
  if (identity(verified) !== identity(current) || current.mtimeMs !== verified.mtimeMs ||
      current.size !== job.total) throw new PodcastError('unsafe');
  try { await link(part!, file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new PodcastError('conflict');
    throw error;
  }
  await unlink(part!);
  const final = await inspect(file, job.part!.identity);
  job.saved = { identity: identity(final), mtime: final.mtimeMs };
  delete job.part;
}

function restore(raw: DownloadJob): DownloadJob {
  if (!validRoot(raw.root) || !size(raw.received) || !size(raw.total) || raw.received > raw.total ||
      !['queued', 'checking', 'downloading', 'verifying', 'paused', 'failed', 'completed'].includes(raw.status)) {
    throw new PodcastError('storage');
  }
  const job: DownloadJob = {
    episode: cleanEpisode(raw.episode), root: raw.root, received: raw.received, total: raw.total,
    status: raw.status === 'completed' || raw.status === 'failed' ? raw.status : 'paused',
  };
  if (raw.problem && downloadProblems.includes(raw.problem)) job.problem = raw.problem;
  if (raw.status === 'completed') {
    if (typeof raw.saved?.identity !== 'string' || !Number.isFinite(raw.saved.mtime) || !job.total ||
        job.received !== job.total || raw.part) throw new PodcastError('storage');
    job.saved = { identity: raw.saved.identity, mtime: raw.saved.mtime };
  } else if (raw.part) {
    const { nonce, identity, digest } = raw.part;
    if (typeof nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(nonce) || typeof identity !== 'string' ||
        typeof digest !== 'string' || !/^[a-f0-9]{32}$/.test(digest)) throw new PodcastError('storage');
    job.part = { nonce, identity, digest };
  }
  return job;
}

export async function readDownloads(file: string) {
  const jobs = new Map<string, DownloadJob>();
  const stats = await lstat(file).catch(error => { if (!isMissing(error)) throw error; });
  if (!stats) return { root: '', jobs };
  if (!stats.isFile() || stats.nlink !== 1 || stats.size > maxIndexBytes) throw new PodcastError('storage');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  if (saved?.version !== 1 || !validRoot(saved.root) ||
      !Array.isArray(saved.jobs) || saved.jobs.length > maxJobs) throw new PodcastError('storage');
  for (const item of saved.jobs) {
    const job = restore(item);
    if (jobs.has(job.episode.id)) throw new PodcastError('storage');
    jobs.set(job.episode.id, job);
  }
  return { root: saved.root as string, jobs };
}

export async function writeDownloads(file: string, root: string, jobs: Iterable<DownloadJob>) {
  const data = JSON.stringify({ version: 1, root, jobs: [...jobs] });
  if (Buffer.byteLength(data) > maxIndexBytes) throw new PodcastError('storage');
  const tmp = file + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, data, { mode: 0o600, flag: 'wx', flush: true });
  try { await rename(tmp, file); }
  catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}
