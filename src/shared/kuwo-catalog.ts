import type { Song } from './contracts.js';

export const KUWO_PAGE_SIZE = 20;

export function objectRow(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.normalize('NFKC').toLowerCase().replace(/\s+/gu, '') : '';
}

function artist(v: unknown): string {
  return text(v).replace(/[&、]/g, '/');
}

// Only a one-sided loss of Latin accent marks is tolerated, and only with
// tighter timing, an exact title and an exact album. Never fold version labels.
function sameArtist(left: unknown, right: unknown, deltaMs: number): boolean {
  const a = artist(left), b = artist(right);
  if (a === b) return true;
  if (deltaMs > 1000 || !/^[\p{Script=Latin}]+$/u.test(a + b)) return false;
  const latin = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '');
  return (a.length >= 5 && /^[a-z]+$/.test(a) && a === latin(b)) ||
    (b.length >= 5 && /^[a-z]+$/.test(b) && b === latin(a));
}

// Ignore film credits only. Keep performance labels, qualifiers and editions.
function title(v: unknown): string {
  const name = text(v);
  const suffix = /[-–—]([^-–—]{1,100}(?:主题曲|主题歌|片尾曲|片头曲|插曲|推广曲))$/u.exec(name);
  if (!suffix || /live|remix|cover|翻唱|现场|伴奏|重制|混音|改编|版本|版|演唱会|串烧/u.test(suffix[1])) return name;
  return name.slice(0, suffix.index);
}

export function searchable(song: Song): boolean {
  return song.source === 'netease' && /^\d{1,20}$/.test(song.id) && Number.isFinite(song.durationMs) &&
    song.durationMs > 0 && song.title.length <= 200 && !!title(song.title) && !!artist(song.artist) && !!text(song.album);
}

export function recordingId(song: Song, input: unknown): string | undefined {
  const row = objectRow(input);
  if (!row || typeof row.rid !== 'string' || !/^MUSIC_[1-9]\d{0,19}$/.test(row.rid)) return;
  const { time } = row;
  if ((typeof time !== 'number' && typeof time !== 'string') || !/^[1-9]\d{0,5}$/.test(String(time)) ||
      Math.abs(Number(time) * 1000 - song.durationMs) > 2000) return;
  if (title(row.song) !== title(song.title) || text(row.album) !== text(song.album) ||
      !sameArtist(row.singer, song.artist, Math.abs(Number(time) * 1000 - song.durationMs))) return;
  return row.rid;
}

export function kuwoMediaUrl(input: unknown): URL | undefined {
  // A path boundary after the hostname rules out userinfo, extra labels and alternate ports.
  if (typeof input !== 'string' || input.length > 4096 || /[\s\\#\x00-\x1f\x7f]/.test(input) ||
      !/^https?:\/\/(?:kw-[a-z]{2}|car-lw|other-l[wv])\.kuwo\.cn\//i.test(input)) return;
  try {
    const url = new URL(input);
    if (!/\.(?:mp3|m4a|ogg|flac)$/i.test(url.pathname)) return;
    url.protocol = 'https:';
    return url;
  } catch { return; }
}

export function oiQuery(keyword: string, rank?: number, legacy = false): URL {
  const url = new URL('https://oiapi.net/api/Kuwo');
  url.searchParams.set('msg', keyword);
  if (rank !== undefined) {
    url.searchParams.set('n', String(rank));
    url.searchParams.set('br', '3');
  }
  url.searchParams.set('page', '1');
  url.searchParams.set(legacy ? 'num' : 'limit', String(KUWO_PAGE_SIZE));
  return url;
}

export function oiData(status: number, input: unknown): unknown {
  const envelope = objectRow(input);
  const code = Number(envelope?.code);
  const failed = (n: number) => n === 403 || n === 429 || (n >= 500 && n < 600);
  let fault = failed(status) ? status : failed(code) ? code : undefined;
  if (status === 200 && !fault) {
    if (code === -10009 || code === -12007) fault = 429;
    else if (code === -2 || code === -10014 || !envelope) fault = 503;
  }
  if (fault) throw Object.assign(new Error('酷我搜索服务暂不可用。'), { status: fault });
  if (status !== 200 || !envelope || (envelope.code != null && code !== 1 && code !== 200)) return;
  return envelope.data;
}
