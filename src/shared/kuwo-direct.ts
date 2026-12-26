import type { ReportIssue } from './source-diagnostics.js';
import type { Song } from './contracts.js';
import type { FishReply } from './fish.js';
import { KUWO_PAGE_SIZE, kuwoMediaUrl, objectRow, rankedRecordings, searchable } from './kuwo-catalog.js';

type Request = (url: URL, signal?: AbortSignal) => Promise<FishReply>;

export function searchCatalog(keywords: string): URL {
  const url = new URL('https://search.kuwo.cn/r.s');
  url.search = new URLSearchParams({
    all: keywords, ft: 'music', pn: '0', rn: String(KUWO_PAGE_SIZE), encoding: 'utf8',
    rformat: 'json', mobi: '1', vipver: '1', strategy: '2012',
  }).toString();
  return url;
}

export function requestRecording(id: string): URL {
  const url = new URL('https://nmobi.kuwo.cn/mobi.s');
  url.search = new URLSearchParams({
    f: 'web', source: 'musicop', type: 'convert_url_with_sign', rid: id, br: '128kmp3',
  }).toString();
  return url;
}

// Keep the local proxy exception limited to the two requests constructed above.
export function isKuwoRequest(url: URL): boolean {
  if (url.hostname === 'search.kuwo.cn') {
    const keywords = url.searchParams.get('all');
    return !!keywords?.trim() && keywords.length <= 300 && !/[\x00-\x1f\x7f]/.test(keywords) &&
      url.href === searchCatalog(keywords).href;
  }
  if (url.hostname === 'nmobi.kuwo.cn') {
    const id = url.searchParams.get('rid') ?? '';
    return /^[1-9]\d{0,19}$/.test(id) && url.href === requestRecording(id).href;
  }
  return false;
}

function unpack(reply: FishReply) {
  const body = objectRow(reply.data);
  for (const status of [reply.status, Number(body?.code)]) {
    if (status === 401 || status === 403 || status === 429 || (status >= 500 && status < 600)) {
      throw Object.assign(new Error('酷我直连服务不可用。'), { status });
    }
  }
  return reply.status === 200 ? body : undefined;
}

function value(input: unknown) {
  return typeof input === 'string' ? input.replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ') : '';
}

export async function resolveKuwoDirect(song: Song, request: Request, signal?: AbortSignal, report?: ReportIssue): Promise<URL | undefined> {
  if (signal?.aborted || !searchable(song)) return;
  const query = searchCatalog([song.title, song.artist].join(' ').trim());
  if (!isKuwoRequest(query)) return;
  const list = unpack(await request(query, signal))?.abslist;
  if (signal?.aborted || !Array.isArray(list)) return;

  const rows = list.slice(0, KUWO_PAGE_SIZE).map(item => {
    const row = objectRow(item);
    return row && {
      rid: row.MUSICRID, song: value(row.SONGNAME || row.NAME), singer: value(row.ARTIST),
      album: value(row.ALBUM), time: row.DURATION, isrc: row.ISRC ?? row.isrc, explicit: row.EXPLICIT ?? row.explicit,
    };
  });
  const matched = rankedRecordings(song, rows);
  if (!matched.length) report?.('no-match');
  for (const { rid } of matched) {
    const id = rid.slice('MUSIC_'.length);
    const result = unpack(await request(requestRecording(id), signal));
    if (signal?.aborted || Number(result?.code) !== 200) return;
    const media = objectRow(result?.data);
    if (result?.freeTrialInfo || media?.freeTrialInfo || media?.preview) { report?.('short-media'); return; }
    if (!media?.url) return;
    // Some errors are served as a successful response pointing at the same short notice
    // for multiple IDs. Never pass that file to the player, even if its host looks valid.
    // This is a track-level refusal, not evidence that the whole service is down.
    const duration = Number(media.duration);
    if (duration > 0 && duration * 1000 < song.durationMs - 2000) { report?.('short-media'); return; }
    if ((typeof media.rid !== 'number' && typeof media.rid !== 'string') || String(media.rid) !== id ||
        (typeof media.duration !== 'number' && typeof media.duration !== 'string') ||
        !Number.isFinite(duration) || duration <= 0 || Math.abs(duration * 1000 - song.durationMs) > 2000) {
      report?.('invalid-media');
      return;
    }
    const url = kuwoMediaUrl(media.url);
    if (!url) report?.('blocked');
    return url;
  }
}
