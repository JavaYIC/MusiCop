import type { ReportIssue } from './source-diagnostics.js';
import type { Song } from './contracts.js';
import type { FishReply } from './fish.js';
import { confirmAudioRow, audioCandidate, translatedCandidate, type AudioCandidate } from './recording.js';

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
  quality?: 2 | 3;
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
type Choice = RecordingMatch | AudioCandidate;
interface Refresh { song: Song; byArtist: boolean; choice: Choice }
function recording(choice: Choice) {
  return 'match' in choice ? choice.match : choice;
}

interface SearchOptions {
  confirmCredit?(song: Song, names: string[], signal: AbortSignal): Promise<boolean>;
  canVerifyAudio?: boolean;
  preferArtist?: boolean;
  quality?: 2 | 3;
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
  private readonly refreshable = new WeakMap<URL, Refresh>();
  private loaded?: Promise<void>;
  private writes = Promise.resolve();
  private legacyParams = false;

  constructor(private readonly request: (url: URL, signal?: AbortSignal) => Promise<FishReply>,
    private readonly cache?: MappingStore, private readonly searchArtist = false,
    private readonly parallelFirst = false, private readonly options: SearchOptions = {}) {}

  // Only the verified desktop reader can switch from standard to high.
  // Conditional matches may require proof specific to the standard encoding.
  private otherQuality(quality: 2 | 3 | undefined, choice?: Choice): 2 | 3 | undefined {
    if (!this.searchArtist || !this.parallelFirst || !this.options.quality) return;
    if (quality === 2) return 3;
    if (this.options.canVerifyAudio && (!choice || !('match' in choice))) return 2;
  }

  async resolve(song: Song, signal?: AbortSignal, report?: ReportIssue): Promise<Selection | undefined> {
    if (!searchable(song)) return undefined;
    await (this.loaded ??= this.restore());
    if (signal?.aborted) return undefined;
    const cached = this.mappings.get(song.id);
    // Rankings can change. Even a warm hit must resolve a fresh URL and prove the same recording.
    const warm = cached && Date.now() - cached.savedAt < CACHE_TTL;
    if (warm) {
      const url = await this.detail(song, cached, signal, report).catch(async (error: unknown) => {
        if (!(error instanceof KuwoQueryMiss)) throw error;
        const next = this.otherQuality(cached.quality ?? this.options.quality);
        if (next && !signal?.aborted) {
          const alternate = { ...cached, quality: next };
          try {
            const media = await this.detail(song, alternate, signal, report);
            if (media && !signal?.aborted && this.mappings.get(song.id) === cached) {
              this.remember(alternate);
              await this.save();
            }
            return media;
          } catch (second) {
            if (!(second instanceof KuwoQueryMiss)) throw second;
          }
        }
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

  // Only a 410 may consume the single unused keyword. Bind the capability
  // to this request's URL object, never persist an address or reuse a rank.
  async refresh(song: Song, old: URL, signal: AbortSignal, report?: ReportIssue): Promise<Selection | undefined> {
    const prior = this.refreshable.get(old);
    if (prior?.song !== song || signal.aborted || (!prior.byArtist && !artistQuery(song))) return;
    this.refreshable.delete(old);
    return this.parallelSearch(song, signal, report, prior, old);
  }

  // Only the corresponding page can authorize use of a speculative first detail.
  // Never contact the media host, record a mapping or report a mismatch here.
  private async parallelSearch(song: Song, parent?: AbortSignal, report?: ReportIssue,
    prior?: Refresh, old?: URL): Promise<Selection | undefined> {
    const scope = new AbortController();
    const signal = parent ? AbortSignal.any([parent, scope.signal]) : scope.signal;
    const stopped = new Promise<undefined>((resolve, reject) => {
      signal.addEventListener('abort', () => parent?.aborted ? resolve(undefined) : reject(signal.reason), { once: true });
    });
    const byArtist = prior ? !prior.byArtist : this.searchArtist && this.options.preferArtist && ambiguousTitle(song);
    const artist = byArtist ? artistQuery(song) : undefined;
    const keyword = artist ?? song.title;
    const page = this.lookup(kuwoQuery(keyword), signal);
    const first = new AbortController();
    const detailSignal = AbortSignal.any([signal, first.signal]);
    const query = kuwoQuery(keyword, 1, false, prior ? 3 : this.options.quality);
    const reply = this.lookup(query, detailSignal).then(data => ({ data }), (error: unknown) => {
      // A service block applies even if the guess was wrong. A missing or
      // broken detail (including code -2) only matters if its rank is chosen.
      const status = error instanceof Error && 'status' in error ? Number(error.status) : 0;
      if (status === 401 || status === 403 || status === 429) scope.abort(error);
      return { error };
    });
    try {
      const selected = this.select(song, page, signal, report, undefined, {
        reply, byArtist: !!artist, cancel: () => first.abort(),
      }, prior?.choice, old);
      return await Promise.race([stopped, selected]);
    } finally {
      scope.abort();
    }
  }

  private async select(song: Song, page: Promise<unknown>, signal?: AbortSignal, report?: ReportIssue,
    warm?: Mapping, first?: FirstDetail, retry?: Choice, old?: URL): Promise<Selection | undefined> {
    let byArtist = !!first?.byArtist;
    let details = 0;
    for (let pass = retry ? 1 : 0; pass < 2; pass++) {
      let data: unknown;
      let emptyKeyword = false;
      try { data = await page; }
      catch (error) {
        if (pass || !this.searchArtist || !(error instanceof KuwoQueryMiss)) throw error;
        emptyKeyword = true;
        data = [];
      }
      if (signal?.aborted) return;
      const list = Array.isArray(data) ? data : record(data)?.items;
      if (!Array.isArray(list)) return;
      const rows = list.slice(0, PAGE_SIZE);
      const choices = this.choices(song, rows, byArtist, retry);
      if (!choices.length && !pass && !warm && signal && this.options.canVerifyAudio && this.options.confirmCredit) {
        const candidate = translatedCandidate(song, rows);
        if (candidate?.translatedArtist && await this.options.confirmCredit(song, candidate.translatedArtist.split(' / '), signal)) {
          choices.push(candidate);
        }
        if (signal.aborted) return;
      }
      if (first && !choices.slice(0, 2).some(choice => recording(choice).index === 0)) {
        first.cancel();
        first = undefined;
      }
      for (const choice of choices) {
        const { rid, index } = recording(choice);
        // A stale cached detail may move to a new rank, never repeat the old one.
        if (warm && !!warm.byArtist === byArtist && warm.rank === index + 1 && warm.rid === rid) continue;
        if (++details > 2) return;
        const mapping: Mapping = { id: song.id, rid, rank: index + 1, savedAt: Date.now() };
        if (byArtist) mapping.byArtist = true;
        // The advisory is on the album, not the song. Retain the standard
        // encoding for its independent byte/sample proof. A different encode
        // can have different encoder padding even for the same recording.
        const advisory = 'match' in choice && choice.albumAdvisory;
        const quality = retry || advisory ? 3 : this.options.quality;
        if (!retry && advisory && this.options.quality === 2 && first) {
          first.cancel();
          first = undefined;
        }
        let url: URL | undefined;
        try {
          url = await this.detail(song, mapping, signal, report, choice, first,
            !pass && !warm && details === 1, quality);
        } catch (error) {
          // A missing tier is not necessarily a missing recording. Spend
          // the second detail slot on the same verified rank before changing
          // keywords. Never repeat a denial, transport error or failed proof.
          if (retry || details !== 1 || warm || !this.searchArtist || !this.parallelFirst ||
              signal?.aborted || !(error instanceof KuwoQueryMiss)) throw error;
          const next = this.otherQuality(quality, choice);
          if (!next) {
            if (pass) throw error;
            retry = choice;
            break;
          }
          details++;
          mapping.quality = next;
          url = await this.detail(song, mapping, signal, report, choice, undefined, false, next);
        }
        if (signal?.aborted) return;
        if (!url) continue;
        if (old?.href === url.href) { report?.('invalid-media'); return; }
        // Neither a conditional hit nor a single can establish its uniqueness
        // from a cached detail. Both require a fresh page on replay.
        if ('match' in choice) return { pendingAudio: url };
        if (choice.basis === 'single') return url;
        this.remember(mapping);
        await this.save();
        return url;
      }
      if (choices.length && (pass || !retry)) return;
      if (signal?.aborted || pass || !this.searchArtist || (!rows.length && !byArtist && !emptyKeyword)) break;
      const other = byArtist ? song.title : artistQuery(song);
      if (!other) break;
      first?.cancel();
      first = undefined;
      byArtist = !byArtist;
      page = this.lookup(kuwoQuery(other), signal);
    }
    report?.(retry ? 'no-audio' : 'no-match');
  }

  private choices(song: Song, rows: unknown[], byArtist: boolean, retry?: Choice): Choice[] {
    const matches = rankedRecordings(song, rows).filter(match => !byArtist || match.basis !== 'single');
    const conditional = !matches.length && this.options.canVerifyAudio
      ? retry && 'match' in retry && retry.translatedArtist ? translatedCandidate(song, rows) : audioCandidate(song, rows)
      : undefined;
    if (!retry) return conditional ? [conditional] : matches;

    // A second keyword can change the ordering, never the recording. Both
    // pages must independently agree on ID, credit, album and recording code.
    if ('match' in retry) {
      return conditional && conditional.match.isrc === retry.match.isrc &&
        confirmAudioRow(song, rows[conditional.match.index], retry) ? [conditional] : [];
    }
    return matches.filter(match => match.isrc === retry.isrc &&
      verifyRecording(song, rows[match.index], retry)).slice(0, 1);
  }

  invalidate(song: Song): void {
    if (song.source === 'netease' && this.mappings.delete(song.id)) void this.save();
  }

  private async lookup(url: URL, signal?: AbortSignal): Promise<unknown> {
    const legacy = () => kuwoQuery(url.searchParams.get('msg')!, Number(url.searchParams.get('n')) || undefined,
      true, url.searchParams.get('br') === '2' ? 2 : 3);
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
    match?: Choice, first?: FirstDetail, allowRefresh = !match, quality = mapping.quality ?? this.options.quality): Promise<URL | undefined> {
    const keyword = mapping.byArtist ? artistQuery(song) : song.title;
    if (!keyword) return;
    let data: unknown;
    if (first && first.byArtist === !!mapping.byArtist && mapping.rank === 1) {
      const reply = await first.reply;
      if ('error' in reply) throw reply.error;
      data = reply.data;
    } else {
      data = await this.lookup(kuwoQuery(keyword, mapping.rank, false, quality), signal);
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
    if (url && allowRefresh && this.parallelFirst && this.searchArtist) {
      const choice = match ?? rankedRecordings(song, [row])[0];
      if (choice) this.refreshable.set(url, { song, byArtist: !!mapping.byArtist, choice });
    }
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
        const { id, rid, rank, savedAt, byArtist, quality } = record(item) ?? {};
        if (byArtist !== undefined && (byArtist !== true || !this.searchArtist)) continue;
        if (typeof id !== 'string' || !TRACK_ID.test(id) || typeof rid !== 'string' || !KUWO_ID.test(rid) ||
            typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1 || rank > PAGE_SIZE ||
            typeof savedAt !== 'number' || !Number.isSafeInteger(savedAt) || savedAt > now ||
            now - savedAt >= CACHE_TTL) continue;
        const tier = (quality === 2 || quality === 3) && (quality === this.options.quality ||
          quality === this.otherQuality(this.options.quality)) ? quality : undefined;
        this.remember({ id, rid, rank, savedAt, quality: tier, ...(byArtist ? { byArtist: true as const } : {}) });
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
