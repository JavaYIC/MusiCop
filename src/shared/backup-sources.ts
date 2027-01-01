import { SourceDiagnostics, sourceError, type SourceNote, type ReportIssue, type MediaVerdict } from './source-diagnostics.js';
import { backupPriority, type BackupSource, type Song, type StreamMediaInfo, type StreamResult } from './contracts.js';
import type { FishReply } from './fish.js';
import { resolveGdTrack } from './gd.js';
import { resolveKuwoDirect } from './kuwo-direct.js';
import { SourceCircuit } from './source-circuit.js';
import { KuwoProvider, KuwoQueryMiss } from './kuwo.js';

const names = { fish: 'Fish', kuwo: '酷我音乐', gd: 'GD 音乐台', kuwoDirect: '酷我直连' };
const cooldownMs = 10 * 60_000;
// GD and Fish normally need one request, a cold Kuwo lookup needs two.
// Let a healthy provider finish alone, but don't wait for its network timeout.
const headStartMs = { lx: 600, fish: 600, kuwo: 900, gd: 600, kuwoDirect: 600 };
const withLx = ['lx', ...backupPriority] as const;

type Attempt = { url: string; media: StreamMediaInfo };
interface ProbeResult { url: URL; providerName: string; pluginId?: string }
type Failure = Extract<StreamResult, { ok: false }>;
interface Continuation { song: Song; failure: Failure; tried: BackupSource[] }
type FailureHistory = Map<BackupSource, { id: string; time: number }>;
interface Sample { id: string; time: number; cost: number; verified: boolean }
interface Options {
  parallelCatalog?: boolean;
  parallelFirst?: boolean;
  confirmCredit?(song: Song, names: string[], signal: AbortSignal): Promise<boolean>;
  inspect?(url: URL, durationMs: number, signal: AbortSignal, song: Song): Promise<MediaVerdict | URL | 'gone'>;
  verifyAudio?(url: URL, signal: AbortSignal, song: Song): Promise<MediaVerdict | URL | 'gone'>;
  lx?: {
    available(): boolean;
    resolve(song: Song, signal: AbortSignal, report?: ReportIssue): Promise<Required<ProbeResult> | undefined>;
  };
  fish(song: Song, signal: AbortSignal): Promise<URL | undefined>;
  request(url: URL, signal?: AbortSignal): Promise<FishReply>;
  cache?: ConstructorParameters<typeof KuwoProvider>[1];
}

export function validAttempts(value: unknown): value is BackupSource[] {
  return Array.isArray(value) && value.length <= withLx.length &&
    new Set(value).size === value.length && [...value].every(item => withLx.includes(item));
}

export function validStreamRetry(value: unknown): boolean {
  return value === 'official' || value === 'alternate' || value === 'public-release' || validAttempts(value);
}

// Health is session-local. An unavailable catalog can still be the last
// working choice for a particular song, so demote it instead of disabling it.
export class BackupSources {
  private readonly kuwo: KuwoProvider;
  private readonly misses: FailureHistory = new Map();
  private readonly mediaFailures: FailureHistory = new Map();
  private readonly demoted = new Map<BackupSource, number>();
  private readonly circuit: SourceCircuit<BackupSource>;
  private readonly samples = new Map<BackupSource, Sample[]>();
  private fastCatalogUntil = 0;
  private readonly pending = new Map<string, Promise<Attempt | undefined>>();
  private readonly continuations = new Map<string, Continuation>();
  private session = 0;
  private readonly diagnostics = new WeakMap<Song, SourceNote[]>();
  private readonly sharedReports = new WeakMap<Promise<Attempt | undefined>, Song>();

  constructor(private readonly options: Options, private readonly now = Date.now) {
    this.circuit = new SourceCircuit(now);
    this.kuwo = new KuwoProvider(options.request, options.cache, options.parallelCatalog, options.parallelFirst, {
      canVerifyAudio: !!options.verifyAudio, preferArtist: options.parallelFirst,
      confirmCredit: options.confirmCredit,
      // The verified desktop reader can handle the high-quality renditions.
      // Stay on the standard tier for legacy/mobile readers and for recovery.
      quality: options.parallelFirst && options.verifyAudio ? 2 : 3,
    });
  }

  resetSession(): void {
    this.session++;
    this.fastCatalogUntil = 0;
    this.continuations.clear();
    this.samples.clear();
    this.misses.clear();
    this.mediaFailures.clear();
    this.demoted.clear();
    // Keep provider rate limits across account changes.
  }

  start(song: Song, failure: Failure, signal?: AbortSignal, prepared?: Promise<Attempt | undefined>): Promise<StreamResult> {
    if (!signal?.aborted) this.continuations.delete(song.id);
    return this.select({ song, failure, tried: [] }, signal, prepared);
  }

  // Only resume a chain previously issued by this instance. Reuse the public
  // metadata and original sign-in prompt, never a cached audio URL.
  retry(id: string, tried: BackupSource[], signal?: AbortSignal): Promise<StreamResult> {
    const prior = this.continuations.get(id);
    if (!prior || !tried.length || !validAttempts(tried) || prior.tried.join() !== tried.join()) {
      throw new Error('Invalid backup sequence');
    }
    if (signal?.aborted) return Promise.resolve(prior.failure);
    this.continuations.delete(id);
    return this.select(prior, signal);
  }

  private async select({ song, failure, tried }: Continuation, signal?: AbortSignal,
    prepared?: Promise<Attempt | undefined>): Promise<StreamResult> {
    const session = this.session;
    const task = prepared ?? this.resolve(song, tried, signal);
    const next = await task;
    if (session !== this.session || signal?.aborted) return failure;
    const owner = this.sharedReports.get(task);
    if (owner && owner !== song) this.diagnostics.set(song, this.diagnostics.get(owner) ?? []);
    if (!next) {
      const diagnostics = this.diagnostics.get(song);
      return diagnostics?.length ? { ...failure, diagnostics } : failure;
    }
    const attempts = next.media.backupAttempts;
    if (attempts) {
      this.continuations.set(song.id, { song, failure, tried: [...attempts] });
      if (this.continuations.size > 8) this.continuations.delete(this.continuations.keys().next().value!);
    }
    return { ok: true, ...next };
  }

  resolve(song: Song, attempted: BackupSource[] = [], signal?: AbortSignal): Promise<Attempt | undefined> {
    if (signal?.aborted || song.source !== 'netease' || !/^\d{1,20}$/.test(song.id) || !validAttempts(attempted) ||
        !Number.isFinite(song.durationMs) || song.durationMs <= 0) return Promise.resolve(undefined);
    // Speculation has its own lifetime. Never cancel another caller's shared probe.
    if (signal) return this.find(song, [...attempted], signal);
    const key = JSON.stringify([this.session, song.id, song.title, song.artist, song.album, song.durationMs, song.isrc, attempted]);
    const current = this.pending.get(key);
    if (current) return current;
    const task = this.find(song, [...attempted]).finally(() => this.pending.delete(key));
    if (this.options.inspect) this.sharedReports.set(task, song);
    this.pending.set(key, task);
    return task;
  }

  private miss(source: BackupSource, id: string, history = this.misses) {
    const last = history.get(source);
    const time = this.now();
    if (last && last.id !== id && time - last.time < cooldownMs) {
      this.demoted.set(source, time + cooldownMs);
    }
    history.set(source, { id, time });
  }

  // One observation per recording. A failed media load replaces the earlier
  // URL success instead of rewarding a fast resolver that returns bad audio.
  private observe(source: BackupSource, id: string, elapsed: number, failed = false, verified = false): void {
    const recent = (this.samples.get(source) ?? []).filter(sample => sample.id !== id);
    const cost = Math.min(3_000, Math.max(0, elapsed)) + (failed ? 2_000 : 0);
    this.samples.set(source, [...recent.slice(-5), { id, time: this.now(), cost, verified }]);
  }

  private penalty(source: BackupSource, time: number): number {
    const recent = (this.samples.get(source) ?? []).filter(sample => time - sample.time < cooldownMs);
    // Only inspected winners on distinct recordings earn a head start. A
    // cancelled runner-up is a latency sample, never proof of a working stream.
    const last = recent.slice(-2);
    if (last.length === 2 && last.every(sample => sample.verified && sample.cost < 400)) {
      return last.every(sample => sample.cost < 200) ? -2 : -1;
    }
    // Ignore a single outlier. Bucket mean latency + 2 s × failure rate to
    // avoid swapping near-equal providers or probing healthy ones for stats.
    if (recent.filter(sample => sample.cost >= headStartMs[source]).length < 2) return 0;
    return Math.round(recent.reduce((sum, sample) => sum + sample.cost, 0) / recent.length / 200);
  }

  private async probe(source: BackupSource, song: Song, signal: AbortSignal, report?: ReportIssue): Promise<ProbeResult | undefined> {
    let url: URL | undefined;
    switch (source) {
      case 'lx': return this.options.lx?.resolve(song, signal, report);
      case 'fish': url = await this.options.fish(song, signal); break;
      case 'kuwoDirect': url = await resolveKuwoDirect(song, this.options.request, signal, report); break;
      case 'kuwo': {
        let selection = await this.kuwo.resolve(song, signal, report);
        for (let pass = 0; selection && !signal.aborted; pass++) {
          const current = selection;
          const conditional = 'pendingAudio' in current;
          const target = conditional ? current.pendingAudio : current;
          const check = conditional ? await this.options.verifyAudio?.(target, signal, song)
            : this.options.inspect ? await this.options.inspect(target, song.durationMs, signal, song) : 'ok';
          if (signal.aborted || check === 'cancelled') return;
          if (check instanceof URL) return { url: check, providerName: names.kuwo };
          if (check === 'ok' && !conditional) return { url: target, providerName: names.kuwo };
          if (!conditional) this.kuwo.invalidate(song);
          if (check === 'gone' && pass === 0) {
            selection = await this.kuwo.refresh(song, target, signal, report);
            if (selection) continue;
          }
          report?.(check === 'gone' ? 'invalid-media' : !check || check === 'ok' ? 'no-match' : check);
          return;
        }
        return;
      }
      case 'gd': url = await resolveGdTrack(song, target => this.options.request(target, signal)); break;
    }
    if (url && !signal.aborted && this.options.inspect) {
      const check = await this.options.inspect(url, song.durationMs, signal, song);
      if (check instanceof URL) return { url: check, providerName: names[source] };
      if (check !== 'ok') {
        if (check !== 'cancelled') {
          report?.(check === 'gone' ? 'invalid-media' : check);
        }
        return;
      }
    }
    return url && { url, providerName: names[source] };
  }

  private find(song: Song, tried: BackupSource[], signal?: AbortSignal): Promise<Attempt | undefined> {
    // The last provider returned a URL but the audio failed to load or match.
    // Earlier members of 'tried' may simply have returned no match.
    const failed = tried.at(-1);
    const diagnostics = this.options.inspect
      ? new SourceDiagnostics(failed ? this.diagnostics.get(song) : undefined) : undefined;
    if (failed) diagnostics?.report(failed)('invalid-media');
    if (failed) {
      this.observe(failed, song.id, 0, true);
      this.miss(failed, song.id, this.mediaFailures);
      if (failed === 'kuwo') {
        this.fastCatalogUntil = 0;
        this.kuwo.invalidate(song);
      }
    }
    const time = this.now();
    const cooling = (source: BackupSource) => Number((this.demoted.get(source) ?? 0) > time);
    const priority = this.options.lx?.available() ? withLx : backupPriority;
    const order = priority.filter(source => !tried.includes(source))
      .sort((a, b) => cooling(a) - cooling(b) || this.penalty(a, time) - this.penalty(b, time));
    const controller = new AbortController();
    return new Promise(resolve => {
      const active = new Map<BackupSource, number>();
      const misses: { source: BackupSource; elapsed: number; error: boolean }[] = [];
      let latest: BackupSource | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result?: Attempt) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        controller.abort();
        // Discard partial misses if the official stream won during speculation.
        if (!signal?.aborted) for (const miss of misses) {
          if (miss.error || !['kuwo', 'kuwoDirect'].includes(miss.source)) {
            this.observe(miss.source, song.id, miss.elapsed, true);
          }
          // A missing recording in a different catalog is not a service outage.
          if (miss.error || (miss.source !== 'kuwo' && miss.source !== 'kuwoDirect')) this.miss(miss.source, song.id);
        }
        if (diagnostics && !signal?.aborted) this.diagnostics.set(song, diagnostics.snapshot());
        resolve(result);
      };
      const cancel = () => finish();
      signal?.addEventListener('abort', cancel, { once: true });
      const parallelPair = this.options.parallelCatalog && this.options.parallelFirst;
      const launch = (companion?: 'kuwo' | 'kuwoDirect') => {
        if (companion && (!order.includes(companion) || cooling(companion))) return;
        if (!companion) clearTimeout(timer);
        const source = companion ? order.splice(order.indexOf(companion), 1)[0] : order.shift();
        if (!source) {
          if (!active.size) finish();
          return;
        }
        const complete = this.circuit.begin(source, controller.signal);
        if (!complete) {
          diagnostics?.report(source)('cooldown');
          if (companion) return;
          return launch();
        }
        if (!companion) latest = source;
        const started = this.now();
        active.set(source, started);
        if (!companion && order.length) timer = setTimeout(launch, headStartMs[source]);
        // Inspection can fail after a successful catalogue lookup. Feed
        // transport failures back to the circuit, never a mere catalogue miss.
        let transport: number | undefined;
        const report: ReportIssue = issue => {
          diagnostics?.report(source)(issue);
          if (issue === 'rate-limit') transport = 429;
          if (issue === 'timeout' || issue === 'network') transport ??= 0;
        };
        void this.probe(source, song, controller.signal, report).then(result => {
          complete(result ? undefined : transport);
          return result;
        }, (error: unknown) => {
          if (source === 'kuwo' && error instanceof KuwoQueryMiss) {
            diagnostics?.report(source)('no-audio');
            complete();
            return undefined;
          }
          const status = error instanceof Error && 'status' in error ? Number(error.status) : 0;
          diagnostics?.report(source)(sourceError(error));
          complete(status);
          return 'error' as const;
        }).then(result => {
          if (controller.signal.aborted) return;
          active.delete(source);
          const now = this.now();
          if (!result || result === 'error') {
            diagnostics?.fallback(source, 'no-audio');
            misses.push({ source, elapsed: now - started, error: result === 'error' || transport !== undefined });
            tried.push(source);
            if (source === 'kuwo' && parallelPair) {
              this.fastCatalogUntil = 0;
              // Replace the failed companion immediately, without advancing
              // or restarting the independent LX/GD/Fish timer.
              if (latest !== source || order[0] !== 'kuwoDirect') launch('kuwoDirect');
            }
            if (latest === source || !active.size) launch();
            return;
          }
          // A slower probe may never settle. Its elapsed time is a lower
          // bound, not a failed lookup. Ignore contenders cancelled early.
          for (const [other, start] of active) {
            if (now - start >= headStartMs[other]) this.observe(other, song.id, now - start);
          }
          if (this.demoted.delete(source)) this.samples.delete(source);
          if (source === 'kuwo' || source === 'kuwoDirect') {
            this.fastCatalogUntil = source === 'kuwo' && now - started < headStartMs.kuwoDirect
              ? now + cooldownMs : 0;
          }
          this.observe(source, song.id, now - started, false, !!this.options.inspect);
          this.misses.delete(source);
          // Only confirmed misses and the winner are consumed. A cancelled
          // contender remains eligible if this URL fails during playback.
          const { url, providerName, pluginId } = result;
          finish({
            url: url.href,
            media: {
              providerName, durationMs: song.durationMs,
              ...(pluginId ? { pluginId } : {}),
              backupSource: source, backupAttempts: [...tried, source],
              ...(priority === withLx || tried.includes('lx') ? { backupRemaining: order.length + active.size > 0 } : {}),
            },
          });
        });
      };
      launch();
      // On a cold desktop session both catalogues can start alongside LX.
      // Suppress the extra request after a fast OIAPI win. A circuit breaker
      // or a miss frees its slot immediately. Only the main chain owns a timer.
      if (this.options.parallelCatalog && !controller.signal.aborted) {
        if (latest !== 'kuwo') launch('kuwo');
        // The fast path also applies when OIAPI has moved to the front
        // (e.g. LX, GD and Fish are cooling down). Its timer still owns 900 ms.
        const pairDirect = parallelPair
          ? time >= this.fastCatalogUntil || !active.has('kuwo')
          : latest === 'kuwo';
        if (pairDirect) launch('kuwoDirect');
      }
    });
  }
}
