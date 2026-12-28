import type { ReportIssue } from './source-diagnostics.js';
import type { Song } from './contracts.js';
import type { FishReply } from './fish.js';
import { confirmMp3Row, mp3Candidate, type Mp3Candidate } from './recording.js';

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
  reply: Promise<{ data: unknown } | { error: unknown }>;
  cancel(): void;
}

type Selection = URL | { pendingMp3: URL };

// A previously successful page can have a missing rank or an empty secondary
// search. Keep the legacy error status for standalone callers, but let the
// scheduler distinguish it from a service outage. Never retry the same rank.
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
    private readonly parallelFirst = false, private readonly canVerifyMp3 = false) {}

  async resolve(song: Song, signal?: AbortSignal, report?: ReportIssue): Promise<Selection | undefined> {
    if (!searchable(song)) return undefined;
    await (this.loaded ??= this.restore());
    if (signal?.aborted) return undefined;
    const cached = this.mappings.get(song.id);
    // Rankings can change. Even a warm hit must resolve a fresh URL and prove the same recording.
    const warm = cached && Date.now() - cached.savedAt < CACHE_TTL;
    if (warm) {
      const url = await this.detail(song, cached, signal, report);
      if (signal?.aborted) return undefined;
      if (url) return url;
    }
    if (cached) this.invalidate(song);
    if (!warm && this.parallelFirst) return this.parallelSearch(song, signal, report);
    return this.select(song, this.lookup(kuwoQuery(song.title), signal), signal, report, warm ? cached : undefined);
  }

  // Only the title page can authorize use of its speculative first detail.
  // Never contact the media host, record a mapping or report a mismatch here.
  private async parallelSearch(song: Song, parent?: AbortSignal, report?: ReportIssue): Promise<Selection | undefined> {
    const scope = new AbortController();
    const signal = parent ? AbortSignal.any([parent, scope.signal]) : scope.signal;
    const stopped = new Promise<undefined>((resolve, reject) => {
      signal.addEventListener('abort', () => parent?.aborted ? resolve(undefined) : reject(signal.reason), { once: true });
    });
    const page = this.lookup(kuwoQuery(song.title), signal);
    const first = new AbortController();
    const detailSignal = AbortSignal.any([signal, first.signal]);
    const reply = this.lookup(kuwoQuery(song.title, 1), detailSignal).then(data => ({ data }), (error: unknown) => {
      // A service block applies even if the guess was wrong. A missing or
      // broken detail (including code -2) only matters if its rank is chosen.
      const status = error instanceof Error && 'status' in error ? Number(error.status) : 0;
      if (status === 401 || status === 403 || status === 429) scope.abort(error);
      return { error };
    });
    try {
      const selected = this.select(song, page, signal, report, undefined, { reply, cancel: () => first.abort() });
      return await Promise.race([stopped, selected]);
    } finally {
      scope.abort();
    }
  }

  private async select(song: Song, page: Promise<unknown>, signal?: AbortSignal, report?: ReportIssue,
    warm?: Mapping, first?: FirstDetail): Promise<Selection | undefined> {
    const data = await page;
    if (signal?.aborted) return undefined;
    const rows = Array.isArray(data) ? data : record(data)?.items;
    if (!Array.isArray(rows)) return undefined;
    let matches = rankedRecordings(song, rows.slice(0, PAGE_SIZE));
    if (first && !matches.slice(0, 2).some(match => match.index === 0)) {
      first.cancel();
      first = undefined;
    }
    const keyword = this.searchArtist && !matches.length && rows.length ? artistQuery(song) : undefined;
    if (keyword) {
      const extra = await this.lookup(kuwoQuery(keyword), signal, true);
      if (signal?.aborted) return;
      const candidates = Array.isArray(extra) ? extra : record(extra)?.items;
      // A narrower page cannot establish that a cross-album single is unique.
      if (Array.isArray(candidates)) {
        const page = candidates.slice(0, PAGE_SIZE);
        matches = rankedRecordings(song, page).filter(match => match.basis !== 'single');
        if (!matches.length && this.canVerifyMp3) {
          const candidate = mp3Candidate(song, page);
          if (candidate) {
            const { rid, index } = candidate.match;
            const mapping: Mapping = { id: song.id, rid, rank: index + 1, byArtist: true, savedAt: Date.now() };
            const url = await this.detail(song, mapping, signal, report, candidate);
            // A conditional candidate must always be rechecked, including on replay.
            if (url && !signal?.aborted) return { pendingMp3: url };
            return;
          }
        }
      }
    }
    if (!matches.length) report?.('no-match');
    let details = 0;
    for (const match of matches) {
      const { rid, index } = match;
      // Avoid duplicate probes after an expired URL or an unchanged stale rank.
      if (warm && !!warm.byArtist === !!keyword && warm.rank === index + 1 && warm.rid === rid) continue;
      if (++details > 2) break;
      const mapping: Mapping = { id: song.id, rid, rank: index + 1, savedAt: Date.now() };
      if (keyword) mapping.byArtist = true;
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

  private async lookup(url: URL, signal?: AbortSignal, secondary = false): Promise<unknown> {
    const legacy = () => kuwoQuery(url.searchParams.get('msg')!, Number(url.searchParams.get('n')) || undefined, true);
    const sentLegacy = this.legacyParams;
    let reply = await this.request(sentLegacy ? legacy() : url, signal);
    const unpack = () => {
      if ((secondary || url.searchParams.has('n')) && reply.status === 200 && Number(record(reply.data)?.code) === -2) {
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
    match?: RecordingMatch | Mp3Candidate, first?: FirstDetail): Promise<URL | undefined> {
    const keyword = mapping.byArtist ? artistQuery(song) : song.title;
    if (!keyword) return;
    let data: unknown;
    if (first && !mapping.byArtist && mapping.rank === 1) {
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
      'match' in match ? confirmMp3Row(song, row, match) : verifyRecording(song, row, match);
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
