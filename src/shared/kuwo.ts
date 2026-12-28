import type { ReportIssue } from './source-diagnostics.js';
import type { Song } from './contracts.js';
import type { FishReply } from './fish.js';
import { confirmAudioRow, audioCandidate, type AudioCandidate } from './recording.js';

import { KUWO_PAGE_SIZE as PAGE_SIZE, objectRow as record, recordingId as matchingId, rankedRecordings, verifyRecording, type RecordingMatch, searchable,
  artistQuery, kuwoMediaUrl, oiQuery as kuwoQuery, oiData } from './kuwo-catalog.js';

export { kuwoMediaUrl, kuwoQuery };
const CACHE_LIMIT = 300;
const CACHE_TTL = 7 * 24 * 60 * 60_000;
const TRACK_ID = /^\d{1,20}$/;
const KUWO_ID = /^MUSIC_\d{1,20}$/;

interface Mapping {
  id: string;
  rid: string;
  rank: number;
  byArtist?: true;
  savedAt: number;
}

interface MappingStore {
  read(): Promise<unknown>;
  write(value: unknown): Promise<void>;
}

interface FirstDetail {
  byArtist: boolean;
  reply: Promise<{ data: unknown } | { error: unknown }>;
  cancel(): void;
}

type Selection = URL | { pendingAudio: URL };

interface SearchOptions {
  canVerifyAudio?: boolean;
  preferArtist?: boolean;
}

// Short titles frequently have unrelated namesakes on the first page.
// Choose which of the two existing queries goes first, without adding a third.
function ambiguousTitle(song: Song): boolean {
  const title = song.title.trim();
  if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{1,3}$/u.test(title)) return true;
  return title.length <= 24 && /^[\p{Script=Latin}\d][\p{Script=Latin}\d.'’!,&?-]*(?: [\p{Script=Latin}\d.'’!,&?-]+){0,3}$/u.test(title);
}

// OIAPI returns HTTP 200 with code -2 for individual keywords and stale
// ranks. Keep the legacy status for standalone callers, but distinguish it
// from a transport failure before it reaches the service circuit breaker.
export class KuwoQueryMiss extends Error {
  readonly status = 503;
}

export class KuwoProvider {
  private readonly mappings = new Map<string, Mapping>();
  private loaded?: Promise<void>;
  private writes = Promise.resolve();
  private legacyParams = false;

  constructor(private readonly request: (url: URL, signal?: AbortSignal) => Promise<FishReply>,
    private readonly cache?: MappingStore, private readonly searchArtist = false,
    private readonly parallelFirst = false, private readonly options: SearchOptions = {}) {}

  async resolve(song: Song, signal?: AbortSignal, report?: ReportIssue): Promise<Selection | undefined> {
    if (!searchable(song)) return undefined;
    await (this.loaded ??= this.restore());
    if (signal?.aborted) return undefined;
    const cached = this.mappings.get(song.id);
    // Rankings can change. Even a warm hit must resolve a fresh URL and prove the same recording.
    const warm = cached && Date.now() - cached.savedAt < CACHE_TTL;
    if (warm) {
      const url = await this.detail(song, cached, signal, report).catch((error: unknown) => {
        if (!(error instanceof KuwoQueryMiss)) throw error;
        // Allow the fresh page to locate the recording at a different rank.
        return undefined;
      });
      if (signal?.aborted) return undefined;
      if (url) return url;
    }
    if (cached) this.invalidate(song);
    if (!warm && this.parallelFirst) return this.parallelSearch(song, signal, report);
    return this.select(song, this.lookup(kuwoQuery(song.title), signal), signal, report, warm ? cached : undefined);
  }

  // Only the corresponding page can authorize use of a speculative first detail.
  // Never contact the media host, record a mapping or report a mismatch here.
  private async parallelSearch(song: Song, parent?: AbortSignal, report?: ReportIssue): Promise<Selection | undefined> {
    const scope = new AbortController();
    const signal = parent ? AbortSignal.any([parent, scope.signal]) : scope.signal;
    const stopped = new Promise<undefined>((resolve, reject) => {
      signal.addEventListener('abort', () => parent?.aborted ? resolve(undefined) : reject(signal.reason), { once: true });
    });
    const artist = this.searchArtist && this.options.preferArtist && ambiguousTitle(song) ? artistQuery(song) : undefined;
    const keyword = artist ?? song.title;
    const page = this.lookup(kuwoQuery(keyword), signal);
    const first = new AbortController();
    const detailSignal = AbortSignal.any([signal, first.signal]);
    const reply = this.lookup(kuwoQuery(keyword, 1), detailSignal).then(data => ({ data }), (error: unknown) => {
      // A service block applies even if the guess was wrong. A missing or
      // broken detail (including code -2) only matters if its rank is chosen.
      const status = error instanceof Error && 'status' in error ? Number(error.status) : 0;
      if (status === 401 || status === 403 || status === 429) scope.abort(error);
      return { error };
    });
    try {
      const selected = this.select(song, page, signal, report, undefined, {
        reply, byArtist: !!artist, cancel: () => first.abort(),
      });
      return await Promise.race([stopped, selected]);
    } finally {
      scope.abort();
    }
  }

  private async select(song: Song, page: Promise<unknown>, signal?: AbortSignal, report?: ReportIssue,
    warm?: Mapping, first?: FirstDetail): Promise<Selection | undefined> {
    let byArtist = !!first?.byArtist;
    let matches: RecordingMatch[] = [];
    let missingRankId: string | undefined;
    for (let pass = 0; pass < 2; pass++) {
      let data: unknown;
      let missing = false;
      try { data = await page; }
      catch (error) {
        // A single empty keyword permits the other, distinct search. Never
        // retry a service error, repeat the keyword or reuse its first detail.
        if (pass || !this.searchArtist || !(error instanceof KuwoQueryMiss)) throw error;
        missing = true;
        data = [];
      }
      if (signal?.aborted) return;
      const list = Array.isArray(data) ? data : record(data)?.items;
      if (!Array.isArray(list)) return;
      const rows = list.slice(0, PAGE_SIZE);
      matches = rankedRecordings(song, rows).filter(match => !byArtist || match.basis !== 'single');
      if (missingRankId) {
        // The artist page already identified the recording. Spend only the
        // remaining detail on that same ID, revalidated on the title page.
        matches = matches.filter(match => match.rid === missingRankId).slice(0, 1);
        if (!matches.length) {
          report?.('no-audio');
          return;
        }
        break;
      }
      if (!pass && byArtist && first && matches[0]?.index === 0) {
        const reply = await first.reply;
        if (signal?.aborted) return;
        if ('error' in reply && reply.error instanceof KuwoQueryMiss) {
          missingRankId = matches[0].rid;
          first = undefined;
          byArtist = false;
          page = this.lookup(kuwoQuery(song.title), signal);
          continue;
        }
      }
      const candidate = !matches.length && this.options.canVerifyAudio ? audioCandidate(song, rows) : undefined;
      if (first && !matches.slice(0, 2).some(match => match.index === 0) && candidate?.match.index !== 0) {
        first.cancel();
        first = undefined;
      }
      if (candidate) {
        const { rid, index } = candidate.match;
        const mapping: Mapping = { id: song.id, rid, rank: index + 1, savedAt: Date.now() };
        if (byArtist) mapping.byArtist = true;
        const url = await this.detail(song, mapping, signal, report, candidate, first);
        // Conditional hits are never cached, including on replay.
        if (url && !signal?.aborted) return { pendingAudio: url };
        return;
      }
      if (pass || matches.length || !this.searchArtist || (!rows.length && !byArtist && !missing)) break;
      const other = byArtist ? song.title : artistQuery(song);
      if (!other) break;
      byArtist = !byArtist;
      page = this.lookup(kuwoQuery(other), signal);
    }
    if (!matches.length) report?.('no-match');
    let details = 0;
    for (const match of matches) {
      const { rid, index } = match;
      // Avoid duplicate probes after an expired URL or an unchanged stale rank.
      if (warm && !!warm.byArtist === byArtist && warm.rank === index + 1 && warm.rid === rid) continue;
      if (++details > 2) break;
      const mapping: Mapping = { id: song.id, rid, rank: index + 1, savedAt: Date.now() };
      if (byArtist) mapping.byArtist = true;
      const url = await this.detail(song, mapping, signal, report, match, first);
      if (signal?.aborted) return undefined;
      if (!url) continue;
      // Single/album matches must prove uniqueness on a fresh page each time.
      if (match.basis === 'single') return url;
      this.remember(mapping);
      await this.save();
      return url;
    }
    return undefined;
  }

  invalidate(song: Song): void {
    if (song.source === 'netease' && this.mappings.delete(song.id)) void this.save();
  }

  private async lookup(url: URL, signal?: AbortSignal): Promise<unknown> {
    const legacy = () => kuwoQuery(url.searchParams.get('msg')!, Number(url.searchParams.get('n')) || undefined, true);
    const sentLegacy = this.legacyParams;
    let reply = await this.request(sentLegacy ? legacy() : url, signal);
    const unpack = () => {
      if (reply.status === 200 && Number(record(reply.data)?.code) === -2) {
        throw new KuwoQueryMiss('未找到对应曲目的可用详情。');
      }
      return oiData(reply.status, reply.data);
    };
    // Only negotiate an older query format for a rejected parameter, never for a service outage.
    if (!sentLegacy && !signal?.aborted && (reply.status === 400 || reply.status === 422 ||
        (reply.status === 200 && Number(record(reply.data)?.code) === -10001))) {
      reply = await this.request(legacy(), signal);
      const data = unpack();
      if (data != null) this.legacyParams = true;
      return data;
    }
    return unpack();
  }

  private async detail(song: Song, mapping: Mapping, signal?: AbortSignal, report?: ReportIssue,
    match?: RecordingMatch | AudioCandidate, first?: FirstDetail): Promise<URL | undefined> {
    const keyword = mapping.byArtist ? artistQuery(song) : song.title;
    if (!keyword) return;
    let data: unknown;
    if (first && first.byArtist === !!mapping.byArtist && mapping.rank === 1) {
      const reply = await first.reply;
      if ('error' in reply) throw reply.error;
      data = reply.data;
    } else {
      data = await this.lookup(kuwoQuery(keyword, mapping.rank), signal);
    }
    const row = record(data);
    if (!row || signal?.aborted) return;
    if (row.preview || row.freeTrialInfo) { report?.('short-media'); return; }
    const verified = !match ? matchingId(song, row) === mapping.rid :
      'match' in match ? confirmAudioRow(song, row, match) : verifyRecording(song, row, match);
    if (!verified ||
        (row.id !== undefined && 'MUSIC_' + row.id !== mapping.rid)) {
      report?.('no-match');
      return;
    }
    const url = kuwoMediaUrl(row.url);
    if (!url && row.url) report?.('blocked');
    return url;
  }

  private remember(mapping: Mapping): void {
    this.mappings.delete(mapping.id);
    this.mappings.set(mapping.id, mapping);
    if (this.mappings.size > CACHE_LIMIT) this.mappings.delete(this.mappings.keys().next().value!);
  }

  private async restore(): Promise<void> {
    if (!this.cache) return;
    try {
      const data = record(await this.cache.read());
      if (data?.version !== 1 || !Array.isArray(data.entries)) return;
      const now = Date.now();
      for (const item of data.entries.slice(-CACHE_LIMIT)) {
        const { id, rid, rank, savedAt, byArtist } = record(item) ?? {};
        if (byArtist !== undefined && (byArtist !== true || !this.searchArtist)) continue;
        if (typeof id !== 'string' || !TRACK_ID.test(id) || typeof rid !== 'string' || !KUWO_ID.test(rid) ||
            typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1 || rank > PAGE_SIZE ||
            typeof savedAt !== 'number' || !Number.isSafeInteger(savedAt) || savedAt > now ||
            now - savedAt >= CACHE_TTL) continue;
        this.remember({ id, rid, rank, savedAt, ...(byArtist ? { byArtist: true as const } : {}) });
      }
    } catch { /* A corrupt or unavailable cache is a cold start. */ }
  }

  private save(): Promise<void> {
    const cache = this.cache;
    if (!cache) return Promise.resolve();
    this.writes = this.writes.then(() => cache.write({ version: 1, entries: [...this.mappings.values()] }))
      .catch(() => { /* Storage failure must not block playback. */ });
    return this.writes;
  }
}
