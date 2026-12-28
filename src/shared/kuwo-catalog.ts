import { objectRow } from './recording.js';
import type { Song } from './contracts.js';
export { normalizeIsrc, objectRow, rankedRecordings, recordingId, searchable, verifyRecording, type RecordingMatch } from './recording.js';

export const KUWO_PAGE_SIZE = 20;

// Constrain a second search to public catalogue metadata. First-artist
// filtering is only a search hint; matching still checks the entire credit.
export function artistQuery(song: Song): string | undefined {
  const lead = song.artist.split(' / ', 1)[0].trim();
  const keyword = song.title.trim() + ' ' + lead;
  if (!lead || !song.title.trim() || keyword.length > 200 || /[\x00-\x1f\x7f]/.test(keyword)) return;
  return keyword;
}

export function kuwoMediaUrl(input: unknown): URL | undefined {
  // A path boundary after the hostname rules out userinfo, extra labels and alternate ports.
  if (typeof input !== 'string' || input.length > 4096 || /[\s\\#\x00-\x1f\x7f]/.test(input) ||
      !/^https?:\/\/(?:kw-[a-z]{2}|car-(?:l[wv]|er)|other-l[wv])\.kuwo\.cn\//i.test(input)) return;
  try {
    const url = new URL(input);
    if (!/\.(?:mp3|m4a|ogg|flac)$/i.test(url.pathname)) return;
    url.protocol = 'https:';
    return url;
  } catch { return; }
}

export function oiQuery(keyword: string, rank?: number, legacy = false, quality: 2 | 3 = 3): URL {
  const url = new URL('https://oiapi.net/api/Kuwo');
  url.searchParams.set('msg', keyword);
  if (rank !== undefined) {
    url.searchParams.set('n', String(rank));
    url.searchParams.set('br', String(quality));
  }
  url.searchParams.set('page', '1');
  url.searchParams.set(legacy ? 'num' : 'limit', String(KUWO_PAGE_SIZE));
  return url;
}

export function oiData(status: number, input: unknown): unknown {
  const envelope = objectRow(input);
  const code = Number(envelope?.code);
  const failed = (n: number) => n === 401 || n === 403 || n === 429 || (n >= 500 && n < 600);
  let fault = failed(status) ? status : failed(code) ? code : undefined;
  if (status === 200 && !fault) {
    if (code === -10009 || code === -12007) fault = 429;
    else if (code === -2 || code === -10014 || !envelope) fault = 503;
  }
  if (fault) throw Object.assign(new Error('酷我搜索服务暂不可用。'), { status: fault });
  if (status !== 200 || !envelope || (envelope.code != null && code !== 1 && code !== 200)) return;
  return envelope.data;
}
