import type { Song } from './contracts.js';
import type { FishReply } from './fish.js';

export function gdQuery(id: string): URL {
  const url = new URL('https://music-api.gdstudio.xyz/api.php');
  url.search = new URLSearchParams({ types: 'url', source: 'netease', id, br: '128' }).toString();
  return url;
}

// GD resolves an exact NetEase ID, not a text search. Reject previews before
// opening the media when size/bitrate already contradict the recording length.
export async function resolveGdTrack(
  song: Song, request: (url: URL) => Promise<FishReply>,
): Promise<URL | undefined> {
  if (song.source !== 'netease' || !/^\d{1,20}$/.test(song.id) ||
      !Number.isFinite(song.durationMs) || song.durationMs <= 0) return undefined;
  const { status, data } = await request(gdQuery(song.id));
  if (status === 429 || (data && typeof data === 'object' && 'code' in data && Number(data.code) === 429)) {
    throw Object.assign(new Error('GD 音乐台请求过于频繁。'), { status: 429 });
  }
  const code = Number((data as { code?: unknown } | undefined)?.code);
  for (const failure of [status, code]) {
    if (failure === 403 || (failure >= 500 && failure < 600)) {
      throw Object.assign(new Error('GD 音乐台暂不可用。'), { status: failure });
    }
  }
  if (status !== 200 || !data || typeof data !== 'object') return undefined;
  const row = data as Record<string, unknown>;
  if ((row.id != null && String(row.id) !== song.id) ||
      (row.source != null && row.source !== 'netease') ||
      (row.code != null && Number(row.code) !== 200) || row.freeTrialInfo ||
      typeof row.url !== 'string' || row.url.length > 4096 ||
      !/^https:\/\/m\d{1,3}\.music\.126\.net\/[^\s\\?#]+\.mp3$/i.test(row.url)) return undefined;
  const kbps = Number(row.br);
  const bytes = Number(row.size);
  if (!Number.isInteger(kbps) || kbps < 64 || kbps > 320 ||
      !Number.isSafeInteger(bytes) || bytes <= 0 ||
      Math.abs(bytes * 8 / kbps - song.durationMs) > Math.max(3000, song.durationMs * 0.08)) return undefined;
  return new URL(row.url);
}
