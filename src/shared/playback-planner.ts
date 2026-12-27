import type { BackupSources } from './backup-sources.js';
import type { BackupSource, Song, StreamResult } from './contracts.js';

type Failure = Extract<StreamResult, { ok: false }>;
type Official = Extract<StreamResult, { ok: true }> | (Failure & { preview?: boolean; temporary?: boolean });
interface Options {
  parallelMetadata?: boolean;
  official(id: string): Promise<Official>;
  song(id: string): Promise<Song | undefined>;
  alternate?(song: Song): Promise<StreamResult | undefined>;
  publicRelease?(song: Song, signal: AbortSignal): Promise<Extract<StreamResult, { ok: true }> | undefined>;
  grant?(url: string): string;
  backups: BackupSources;
}

const preparationMs = 15_000;
const previewMs = 5 * 60_000;
const publicReleaseMs = 1600;

// The next-track slot is single-use. Only the official provider is contacted
// ahead of playback, and an address is never granted to the player early.
export class PlaybackPlanner {
  private next?: { id: string; expires: number; result: Promise<Official | undefined>; timer: ReturnType<typeof setTimeout> };
  private readonly previews = new Map<string, { song: Song; expires: number }>();
  private active?: AbortController;
  private releaseRetry?: { song: Song; failure: Failure };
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
    this.next = { id, result, timer, expires: this.now() + preparationMs };
  }

  private clearNext(): void {
    if (this.next) clearTimeout(this.next.timer);
    this.next = undefined;
  }

  cancel(): void {
    this.clearNext();
    this.releaseRetry = undefined;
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

  private async checkRelease(song: Song, parent: AbortSignal) {
    const lookup = this.options.publicRelease;
    if (!lookup || parent.aborted) return;
    // The provider SDK cannot interrupt an in-flight call. Bound the whole
    // branch, including the second hop, and ignore late replies.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), publicReleaseMs);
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
    }
  }

  async play(id: string, failed: BackupSource[] | 'public-release' = []): Promise<StreamResult> {
    const slot = this.next?.id === id && this.next.expires > this.now() ? this.next.result : undefined;
    const retry = this.releaseRetry;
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
    try {
      if (failed === 'public-release') {
        if (!retry || retry.song.id !== id) throw new Error('Invalid release retry');
        const result = await backups.start(retry.song, retry.failure, signal);
        assertCurrent();
        return this.grant(result);
      }
      if (failed.length) {
        const result = await backups.retry(id, failed, signal);
        assertCurrent();
        return this.grant(result);
      }

      const prior = this.previews.get(id);
      const repeat = !slot && prior && prior.expires > this.now() ? prior.song : undefined;
      // Only a recent, explicit preview on this recording permits a parallel
      // lookup. Neither a lookup failure nor a missing URL is evidence of one.
      const official = slot ?? this.options.official(id);
      // Only the selected track can warm public metadata. Never prefetch
      // third-party URLs or wait for metadata when the primary stream works.
      const metadata = !repeat && !slot && this.options.parallelMetadata
        ? this.options.song(id).catch(() => undefined) : undefined;
      const speculative = repeat
        ? backups.resolve(repeat, [], signal).catch(() => undefined) : undefined;
      const direct = await official;
      assertCurrent();
      const result = direct ?? await this.options.official(id);
      assertCurrent();
      this.previews.delete(id);
      if (result.ok) return this.grant(result);
      const failure: Failure = { ok: false, code: result.code, message: result.message };
      const track = repeat ?? await (metadata ?? this.options.song(id).catch(() => undefined));
      assertCurrent();
      if (!track || track.id !== id || track.source !== 'netease') return failure;
      const alternate = await this.options.alternate?.(track);
      assertCurrent();
      if (alternate) return alternate;
      if (result.preview) {
        this.previews.set(id, { song: { ...track }, expires: this.now() + previewMs });
        if (this.previews.size > 100) this.previews.delete(this.previews.keys().next().value!);
      }
      const sources = backups.start(track, failure, signal, speculative);
      // A second public listing is eligible only after a confirmed preview.
      // A miss on either path must not discard a slower valid result.
      const release = result.preview && this.options.publicRelease ? this.checkRelease(track, signal) : undefined;
      const first = await (release ? Promise.race([release, sources]) : sources);
      const backup = !first ? await sources : first.ok ? first : (await release ?? first);
      assertCurrent();
      if (backup.ok && backup.media?.publicRelease) this.releaseRetry = { song: track, failure };
      return this.grant(backup);
    } finally {
      if (this.active === controller) this.active = undefined;
      controller.abort();
    }
  }
}
