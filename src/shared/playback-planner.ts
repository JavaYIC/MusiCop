import type { BackupSources } from './backup-sources.js';
import type { Song, StreamResult, StreamRetry } from './contracts.js';
import { playbackMessages } from './playback.js';

type Failure = Extract<StreamResult, { ok: false }>;
type Official = Extract<StreamResult, { ok: true }> | (Failure & { preview?: boolean; temporary?: boolean });
export interface ResolverProgress { tried: Set<string>; spentMs: number }

// Only the current selection may continue, and only from the stage that
// actually supplied its media. No address or caller-supplied metadata is kept.
interface Fallback {
  id: string;
  metadata?: Song | Promise<Song | undefined>;
  failure: Failure;
  preview?: boolean;
  progress?: ResolverProgress;
}
type Continuation = (Fallback & { kind: 'official' | 'alternate' }) |
  { id: string; kind: 'official'; localTrack: Song } |
  { id: string; kind: 'public-release'; track: Song; failure: Failure } | { id: string; kind: 'backup' };

interface Options {
  parallelMetadata?: boolean;
  official(id: string): Promise<Official>;
  song(id: string): Promise<Song | undefined>;
  warmLocal?(song: Song, signal: AbortSignal): Promise<boolean>;
  local?(song: Song, signal: AbortSignal): Promise<string | undefined>;
  alternate?(song: Song, signal: AbortSignal, progress: ResolverProgress): Promise<StreamResult | undefined>;
  publicRelease?(song: Song, signal: AbortSignal): Promise<Extract<StreamResult, { ok: true }> | undefined>;
  grant?(url: string): string;
  backups: BackupSources;
}

const preparationMs = 15_000;
const previewMs = 5 * 60_000;
const publicReleaseMs = 1600;
const parallelReleaseMs = 6000;
type LocalMatch = { song: Song; url: string };

// Keep a single read alive while the official provider is answering. If the
// official reply is a preview we can still use a late local match.
async function waitForLocal(read: Promise<LocalMatch | undefined>, signal: AbortSignal) {
  if (signal.aborted) return;
  let stop!: () => void;
  const stopped = new Promise<undefined>(done => { stop = () => done(undefined); });
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, 450);
  try {
    return await Promise.race([read, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

interface Preparation {
  id: string;
  expires: number;
  result: Promise<Official | undefined>;
  metadata?: Promise<Song | undefined>;
  release?: Extract<StreamResult, { ok: true }>;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
}

// Single-use, official-only network requests. No media grants or third-party
// queries until playback. The local file must still be revalidated on use.
export class PlaybackPlanner {
  private next?: Preparation;
  private readonly previews = new Map<string, { song: Song; expires: number }>();
  private active?: AbortController;
  private continuation?: Continuation;
  private session = 0;

  constructor(private readonly options: Options, private readonly now = Date.now) {}

  prepareNext(id: string): void {
    if (this.next?.id === id && this.next.expires > this.now()) return;
    this.clearNext();
    if (!/^[1-9]\d{0,19}$/.test(id)) return;
    const result = this.options.official(id).then(
      value => !value.ok && value.temporary ? undefined : value, () => undefined,
    );
    const timer = setTimeout(() => this.clearNext(), preparationMs);
    const slot: Preparation = { id, result, timer, expires: this.now() + preparationMs, controller: new AbortController() };
    this.next = slot;
    if (this.options.parallelMetadata) {
      slot.metadata = this.verifiedTrack({ id });
      void this.preflight(slot, slot.metadata).catch(() => {});
    }
  }

  private async preflight(slot: Preparation, metadata: Promise<Song | undefined>) {
    const track = await metadata;
    const { signal } = slot.controller;
    if (!track || signal.aborted) return;
    const local = await this.options.warmLocal?.(track, signal);
    if (local || signal.aborted) return;
    const official = await slot.result;
    if (signal.aborted || !official || official.ok || !official.preview || !this.options.publicRelease) return;
    const release = await this.options.publicRelease(track, AbortSignal.any([signal, AbortSignal.timeout(publicReleaseMs)]));
    if (!signal.aborted && this.next === slot && release?.media?.publicRelease) slot.release = release;
  }

  private clearNext(): void {
    if (this.next) {
      clearTimeout(this.next.timer);
      this.next.controller.abort();
    }
    this.next = undefined;
  }

  cancel(): void {
    this.clearNext();
    this.continuation = undefined;
    this.active?.abort();
    this.active = undefined;
  }

  resetSession(): void {
    this.session++;
    this.cancel();
    this.previews.clear();
    this.options.backups.resetSession();
  }

  private grant(result: StreamResult): StreamResult {
    if (!result.ok || !this.options.grant) return result;
    return { ...result, url: this.options.grant(result.url) };
  }

  private async checkRelease(song: Song, parent: AbortSignal, sources: Promise<StreamResult>) {
    const lookup = this.options.publicRelease;
    if (!lookup || parent.aborted) return;
    // After the normal deadline, use only time the other sources are already
    // taking. Never delay a winner or wait longer for a failed backup chain.
    const timeout = new AbortController();
    const stop = () => timeout.abort();
    const timer = setTimeout(() => { void sources.then(stop, stop); }, publicReleaseMs);
    const ceiling = setTimeout(stop, parallelReleaseMs);
    const signal = AbortSignal.any([parent, timeout.signal]);
    const cancelled = new Promise<undefined>(resolve => {
      signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    try {
      return await Promise.race([lookup(song, signal), cancelled]);
    } catch {
      return;
    } finally {
      clearTimeout(timer);
      clearTimeout(ceiling);
    }
  }

  private async verifiedTrack({ id, metadata }: Pick<Fallback, 'id' | 'metadata'>): Promise<Song | undefined> {
    const track = await (metadata ?? this.options.song(id).catch(() => undefined));
    if (track?.id === id && track.source === 'netease' &&
        Number.isFinite(track.durationMs) && track.durationMs > 0) return track;
  }

  // The renderer cannot nominate a filesystem path or supply the reference
  // metadata. A slow disk must not hold the online chain indefinitely.
  private async checkLocal(track: Promise<Song | undefined>, signal: AbortSignal) {
    const resolve = this.options.local;
    if (!resolve || signal.aborted) return;
    try {
      const song = await track;
      if (!song || signal.aborted) return;
      const url = await resolve(song, signal);
      if (url && !signal.aborted) return { song, url };
    } catch {
      // An inaccessible file is a miss, not the end of the playback request.
    }
  }

  async play(id: string, failed: StreamRetry = [], needDuration = false): Promise<StreamResult> {
    const preparedNext = !failed.length && this.next?.id === id && this.next.expires > this.now() ? this.next : undefined;
    const slot = preparedNext?.result;
    const retry = this.continuation;
    if (failed.length && (retry?.id !== id || retry.kind !== (Array.isArray(failed) ? 'backup' : failed))) {
      throw new Error(failed === 'public-release' ? 'Invalid release retry' : 'Invalid stream retry');
    }
    this.cancel();
    const session = this.session;
    // All probes for one selection share a lifetime, including a retry after
    // the player rejects a URL. Late SDK replies still need a freshness check.
    const controller = new AbortController();
    this.active = controller;
    const { signal } = controller;
    const assertCurrent = () => {
      if (session !== this.session) throw new Error('登录状态已变更，请重新打开歌曲。');
      if (signal.aborted) throw new Error('已切换歌曲。');
    };
    const { backups } = this.options;
    let localRead: Promise<LocalMatch | undefined> | undefined;
    const localMedia = ({ song, url }: LocalMatch): StreamResult =>
      ({ ok: true, url, media: { providerName: '本地音乐', durationMs: song.durationMs } });
    const finish = (result: StreamResult) => {
      assertCurrent();
      const granted = this.grant(result);
      if (granted.ok && granted.media?.backupSource) this.continuation = { id, kind: 'backup' };
      return granted;
    };
    const fallback = async (state: Fallback, prepared?: ReturnType<BackupSources['resolve']>) => {
      const { failure, preview } = state;
      const track = await this.verifiedTrack(state);
      assertCurrent();
      if (!track) return failure;
      if (localRead) {
        const late = await waitForLocal(localRead, signal);
        assertCurrent();
        if (late) {
          // Official already failed. A decoder failure must resume at backups.
          this.continuation = { ...state, kind: 'official', metadata: track };
          return localMedia(late);
        }
      }

      if (preview && preparedNext?.release) {
        const result = finish(preparedNext.release);
        this.continuation = { id, kind: 'public-release', track, failure };
        return result;
      }

      if (this.options.alternate) {
        const progress = state.progress ?? { tried: new Set<string>(), spentMs: 0 };
        const alternate = await this.options.alternate(track, signal, progress).catch(() => undefined);
        assertCurrent();
        if (alternate?.ok && alternate.media && alternate.url) {
          this.continuation = { id, kind: 'alternate', metadata: track, failure, preview, progress };
          return { ...alternate, media: { ...alternate.media, alternate: true as const } };
        }
      }
      if (preview) {
        this.previews.set(id, { song: { ...track }, expires: this.now() + previewMs });
        if (this.previews.size > 100) this.previews.delete(this.previews.keys().next().value!);
      }
      const sources = backups.start(track, failure, signal, prepared);
      // A second public listing is eligible only after a confirmed preview.
      // A miss on either path must not discard a slower valid result.
      const release = preview && this.options.publicRelease ? this.checkRelease(track, signal, sources) : undefined;
      const first = await (release ? Promise.race([release, sources]) : sources);
      const backup = !first ? await sources : first.ok ? first : (await release ?? first);
      const result = finish(backup);
      if (result.ok && result.media?.publicRelease) {
        this.continuation = { id, kind: 'public-release', track, failure };
      }
      return result;
    };
    try {
      if (Array.isArray(failed) && failed.length) return finish(await backups.retry(id, failed, signal));
      if (typeof failed === 'string' && retry && retry.kind !== 'backup' && !('localTrack' in retry)) {
        if (retry.kind === 'public-release') {
          return finish(await backups.start(retry.track, retry.failure, signal));
        }
        return await fallback(retry);
      }

      const prior = this.previews.get(id);
      this.previews.delete(id);
      const repeat = !slot && prior && prior.expires > this.now() ? prior.song : undefined;
      // Local failures use the existing primary-media retry channel. Resume at
      // the official provider once instead of selecting the same file again.
      let localMetadata = preparedNext?.metadata?.then(track => track ?? (!signal.aborted
        ? this.verifiedTrack({ id }) : undefined));
      if (failed === 'official' && retry && 'localTrack' in retry) {
        localMetadata = Promise.resolve(retry.localTrack);
      } else if (!failed.length && this.options.local) {
        localMetadata ??= this.verifiedTrack({ id, metadata: repeat });
        localRead = this.checkLocal(localMetadata, signal);
        const local = await waitForLocal(localRead, signal);
        assertCurrent();
        if (local) {
          this.continuation = { id, kind: 'official', localTrack: local.song };
          return localMedia(local);
        }
      }
      // Only a recent, explicit preview on this recording permits a parallel
      // lookup. Neither a lookup failure nor a missing URL is evidence of one.
      const official = slot ?? this.options.official(id);
      // A normal primary hit never waits for metadata. Only old or incomplete
      // selections need to fetch the reference duration before a media grant.
      const metadata = localMetadata ?? (!repeat && !slot && this.options.parallelMetadata
        ? this.options.song(id).catch(() => undefined) : undefined);
      const speculative = repeat
        ? backups.resolve(repeat, [], signal).catch(() => undefined) : undefined;
      const direct = await official;
      assertCurrent();
      const result = direct ?? await this.options.official(id);
      assertCurrent();
      if (result.ok) {
        const state: Fallback = { id, metadata: repeat ?? metadata,
          failure: { ok: false, code: 'FULL_STREAM_UNAVAILABLE', message: playbackMessages.unavailable } };
        let media = result;
        if (needDuration) {
          const track = await this.verifiedTrack(state);
          assertCurrent();
          if (!track) return state.failure;
          state.metadata = track;
          media = { ...result, media: { providerName: '网易云音乐', ...result.media, durationMs: track.durationMs } };
        }
        const granted = this.grant(media);
        this.continuation = { ...state, kind: 'official' };
        return granted;
      }
      const failure: Failure = { ok: false, code: result.code, message: result.message };
      return await fallback({ id, metadata: repeat ?? metadata, failure, preview: result.preview }, speculative);
    } catch (error) {
      // A late provider rejection belongs to the superseded selection.
      assertCurrent();
      throw error;
    } finally {
      if (this.active === controller) this.active = undefined;
      controller.abort();
    }
  }
}
