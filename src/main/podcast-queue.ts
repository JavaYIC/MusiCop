import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { podcastBatchLimit, type DownloadAction, type DownloadProblem, type DownloadShelf,
  type DownloadUpdate, type EpisodeKey } from '../shared/podcast-downloads.js';
import { recordingResponse } from './local-recordings.js';
import { checkedRoot, cleanEpisode, discardPart, maxJobs, readDownloads, savedFile,
  writeDownloads, type DownloadJob } from './podcast-files.js';
import { PodcastError, type EpisodeGrant } from './podcast-grant.js';
import { saveEpisode, type FetchEpisode } from './podcast-transfer.js';

interface DownloadHost {
  choose(): Promise<string | undefined>;
  open(root: string): Promise<void>;
  reveal(file: string): void;
}
type GrantReader = (key: EpisodeKey, signal: AbortSignal) => Promise<EpisodeGrant>;
const prefix = 'app://player/podcast-audio/';
const state = ({ status, received, total, problem }: DownloadJob) => ({ status, received, total, problem });
const mediaScopeMs = 24 * 60 * 60_000;

function failure(error: unknown): DownloadProblem {
  if (error instanceof PodcastError) return error.problem;
  const code = (error as NodeJS.ErrnoException)?.code ?? '';
  if (code === 'ERR_RESTRICTED_ADDRESS') return 'unsafe';
  if (['ENOSPC', 'EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EROFS', 'ENAMETOOLONG', 'ENOTSUP', 'EIO'].includes(code)) {
    return 'storage';
  }
  return 'network';
}

// The SDK has its own timeout but cannot cancel an in-flight lookup. A pause
// stops waiting immediately; the provider checks the signal before the next call.
function interruptible<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

export class PodcastQueue {
  private readonly file: string;
  private loading?: Promise<void>;
  private root = '';
  private jobs = new Map<string, DownloadJob>();
  private revision = 0;
  private operations = Promise.resolve();
  private writing = Promise.resolve();
  private current?: { job: DownloadJob; controller: AbortController; done: Promise<void> };
  private errors = 0;
  private readonly grants = new Map<string, { job: DownloadJob; until: number; scope: AbortController }>();

  constructor(profile: string, private readonly grant: GrantReader, private readonly emit: (update: DownloadUpdate) => void,
    private readonly fetchAudio?: FetchEpisode) {
    this.file = path.join(profile, 'podcast-downloads.json');
  }

  get busy() { return !!this.current; }

  private load() {
    return this.loading ??= readDownloads(this.file).then(({ root, jobs }) => {
      this.root = root;
      this.jobs = jobs;
    }).catch(() => { this.loading = undefined; throw new PodcastError('storage'); });
  }

  private persist() {
    const save = this.writing.then(() => writeDownloads(this.file, this.root, this.jobs.values()));
    this.writing = save.catch(() => {});
    return save.catch(() => { throw new PodcastError('storage'); });
  }

  private changed(job: DownloadJob) {
    this.emit({ revision: ++this.revision, id: job.episode.id, state: state(job) });
  }

  private shelf(cancelled = false): DownloadShelf {
    return {
      revision: this.revision, folder: this.root ? path.basename(this.root) || this.root : '', cancelled,
      items: [...this.jobs.values()].map(job => ({ episode: { ...job.episode }, ...state(job) })),
    };
  }

  private serialize<T>(run: () => Promise<T>) {
    const result = this.operations.then(run);
    this.operations = result.then(() => {}, () => {});
    return result;
  }

  act(action: DownloadAction, host: DownloadHost) {
    return this.serialize(async () => {
      await this.load();
      switch (action?.type) {
        case 'list': {
          const ready = [...this.jobs.values()].filter(j => j.status === 'completed');
          for (let i = 0; i < ready.length; i += 8) {
            await Promise.all(ready.slice(i, i + 8).map(job => this.local(job)));
          }
          return this.shelf();
        }
        case 'choose': {
          const folder = await host.choose();
          if (!folder) return this.shelf(true);
          const original = this.root;
          this.root = await checkedRoot(folder);
          try { await this.persist(); } catch (error) { this.root = original; throw error; }
          break;
        }
        case 'open':
          await host.open(await checkedRoot(this.root));
          return this.shelf();
        case 'pauseAll':
          this.pauseWaiting();
          if (this.current) await this.pause(this.current.job);
          if (this.root) await this.persist();
          break;
        case 'resumeAll':
          this.errors = 0;
          for (const job of this.jobs.values()) {
            if (job.status !== 'paused') continue;
            delete job.problem;
            job.status = 'queued';
          }
          if (this.root) await this.persist();
          break;
        case 'add': {
          if (!Array.isArray(action.episodes) || !action.episodes.length || action.episodes.length > podcastBatchLimit) {
            throw new PodcastError('changed');
          }
          const requested = new Map(action.episodes.map(cleanEpisode).map(item => [item.id, item]));
          for (const id of this.jobs.keys()) requested.delete(id);
          if (!requested.size) return this.shelf();
          if (this.jobs.size + requested.size > maxJobs) throw new PodcastError('storage');
          const folder = this.root || await host.choose();
          if (!folder) return this.shelf(true);
          const original = this.root;
          this.root = await checkedRoot(folder);
          for (const episode of requested.values()) {
            this.jobs.set(episode.id, { episode, root: this.root, status: 'queued', received: 0, total: 0 });
          }
          try { await this.persist(); } catch (error) {
            for (const id of requested.keys()) this.jobs.delete(id);
            this.root = original;
            throw error;
          }
          break;
        }
        case 'pause': case 'resume': case 'retry': case 'cancel': case 'forget': case 'reveal': {
          const job = this.jobs.get(action.id);
          if (!job) return this.shelf();
          if (action.type === 'reveal') {
            const local = await this.local(job);
            if (local) host.reveal(local.file);
            return this.shelf();
          }
          if (action.type === 'pause' || action.type === 'cancel') {
            await this.pause(job);
            if (action.type === 'cancel' && job.status !== 'completed') {
              await discardPart(job);
              this.jobs.delete(action.id);
            }
          } else if (action.type === 'forget') {
            // Removing a record never deletes the user's completed MP3.
            if (job.status === 'completed' || (job.status === 'failed' && !job.part)) this.jobs.delete(action.id);
          } else if ((action.type === 'resume' && job.status === 'paused') ||
                     (action.type === 'retry' && job.status === 'failed')) {
            this.errors = 0;
            job.status = 'queued';
            delete job.problem;
          }
          await this.persist();
          break;
        }
        default: throw new PodcastError('changed');
      }
      this.revision++;
      this.pump();
      return this.shelf();
    });
  }

  private async pause(job: DownloadJob) {
    if (job.status === 'queued') job.status = 'paused';
    if (this.current?.job === job) {
      this.current.controller.abort();
      await this.current.done;
    }
  }

  private pauseWaiting(problem?: DownloadProblem) {
    for (const job of this.jobs.values()) {
      if (job.status !== 'queued') continue;
      job.status = 'paused';
      job.problem = problem;
      this.changed(job);
    }
  }

  suspend() {
    return this.serialize(async () => {
      if (!this.root) return;
      this.pauseWaiting();
      if (this.current) await this.pause(this.current.job);
      await this.persist();
    });
  }

  private pump() {
    if (this.current) return;
    const job = [...this.jobs.values()].find(item => item.status === 'queued');
    if (!job) return;
    const controller = new AbortController();
    const done = this.run(job, controller.signal).finally(() => {
      this.current = undefined;
      this.pump();
    });
    this.current = { job, controller, done };
  }

  private async run(job: DownloadJob, signal: AbortSignal) {
    job.status = 'checking';
    this.changed(job);
    let last = 0;
    try {
      const grant = await interruptible(this.grant(job.episode, signal), signal);
      signal.throwIfAborted();
      await saveEpisode(job, grant, signal, async () => {
        this.changed(job);
        await this.persist();
      }, () => {
        const now = Date.now();
        if (job.status !== 'verifying' && now - last < 250) return;
        last = now;
        this.changed(job);
      }, this.fetchAudio);
      this.errors = 0;
    } catch (error) {
      if (signal.aborted) job.status = 'paused';
      else {
        job.status = 'failed';
        const reason = job.problem = failure(error);
        this.errors = reason === 'network' ? this.errors + 1 : 0;
        if (reason === 'busy' || reason === 'unsafe' || reason === 'storage' || this.errors >= 2) this.pauseWaiting(reason);
      }
    }
    try { await this.persist(); }
    catch {
      this.pauseWaiting('storage');
      job.problem = 'storage';
    }
    this.changed(job);
  }

  private async local(job: DownloadJob) {
    if (job.status !== 'completed') return;
    try { return await savedFile(job); }
    catch {
      job.status = 'failed';
      job.problem = 'missing';
      job.received = 0;
      delete job.saved;
      this.changed(job);
      await this.persist().catch(() => {});
    }
  }

  async stream(id: string) {
    await this.load();
    const job = this.jobs.get(id);
    if (!job || !await this.local(job)) return;
    const now = Date.now();
    for (const [key, entry] of this.grants) {
      if (entry.until <= now || this.grants.size >= 32) {
        entry.scope.abort();
        this.grants.delete(key);
      }
    }
    const grant = randomUUID();
    this.grants.set(grant, { job, until: now + mediaScopeMs, scope: new AbortController() });
    return prefix + grant;
  }

  async response(grant: string, request: Request) {
    const entry = this.grants.get(grant);
    if (entry && entry.until > Date.now() && request.method === 'GET' && request.url === prefix + grant) {
      const item = await this.local(entry.job);
      if (item) return recordingResponse(request, item, entry.scope.signal);
    }
    return new Response(null, { status: 404 });
  }
}
