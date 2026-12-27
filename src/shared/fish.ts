import type { Song } from './contracts.js';

export const FISH_ENDPOINTS = [
  'https://musicapi.haitangw.net/music/wy_song_kw.php',
  'https://music.haitangw.cc/music/wy_song_kw.php',
] as const;

export interface FishReply {
  status: number;
  data?: unknown;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function normalize(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase() : '';
}

function matchingAudio(reply: unknown, song: Song): URL | undefined {
  const body = record(reply);
  const track = record(body?.data);
  if (body?.code !== 200 || !track || track.rid !== song.id ||
      normalize(track.name) !== normalize(song.title) ||
      normalize(track.artist) !== normalize(song.artist) ||
      normalize(track.album) !== normalize(song.album)) return undefined;

  const length = typeof track.duration === 'string' ? /^(\d{1,3})分([0-5]?\d)秒$/.exec(track.duration) : null;
  if (!length) return undefined;
  const durationMs = (Number(length[1]) * 60 + Number(length[2])) * 1_000;
  if (Math.abs(durationMs - song.durationMs) > 2_000) return undefined;

  if (typeof track.url !== 'string' || track.url.length > 4096) return undefined;
  try {
    const url = new URL(track.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash ||
        !/^iot\d{1,3}\.music\.126\.net$/.test(url.hostname) || !/\.mp3$/i.test(url.pathname)) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

export async function resolveFishTrack(
  song: Song, request: (url: URL) => Promise<FishReply>, signal?: AbortSignal,
): Promise<URL | undefined> {
  if (song.source !== 'netease' || !/^\d{1,20}$/.test(song.id) ||
      !Number.isFinite(song.durationMs) || song.durationMs <= 0) return undefined;

  let responded = false;
  let denied = false;
  for (const address of FISH_ENDPOINTS) {
    if (signal?.aborted) return undefined;
    const endpoint = new URL(address);
    endpoint.search = new URLSearchParams({ type: 'json', id: song.id, level: 'standard' }).toString();
    const reply = await request(endpoint).catch(() => undefined);
    if (reply?.status === 429 || Number(record(reply?.data)?.code) === 429) {
      throw Object.assign(new Error('Fish 请求过于频繁。'), { status: 429 });
    }
    const code = Number(record(reply?.data)?.code);
    if (reply?.status === 403 || code === 403) denied = true;
    if (reply?.status === 200 && code !== 403 && !(code >= 500 && code < 600)) responded = true;
    const media = reply?.status === 200 ? matchingAudio(reply.data, song) : undefined;
    if (media) return media;
  }
  if (signal?.aborted) return undefined;
  if (!responded) {
    throw Object.assign(new Error('Fish 服务暂不可用。'), { status: denied ? 403 : 503 });
  }
  return undefined;
}
