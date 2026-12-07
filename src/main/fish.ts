import type { Song } from '../shared/contracts.js';
import { FISH_ENDPOINTS, publicHttpsUrl, readPublicJson } from './public-https.js';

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

  const url = publicHttpsUrl(track.url);
  if (!url || url.search || !/^iot\d{1,3}\.music\.126\.net$/.test(url.hostname) ||
      !/\.mp3$/i.test(url.pathname)) return undefined;
  return url;
}

export async function resolveFishAudio(song: Song): Promise<URL | undefined> {
  if (song.source !== 'netease' || !/^\d{1,20}$/.test(song.id) ||
      !Number.isFinite(song.durationMs) || song.durationMs <= 0) return undefined;

  for (const address of FISH_ENDPOINTS) {
    const endpoint = new URL(address);
    endpoint.search = new URLSearchParams({ type: 'json', id: song.id, level: 'standard' }).toString();
    const reply = await readPublicJson(endpoint, { maxBytes: 64 * 1024, timeoutMs: 4_000 })
      .catch(() => undefined);
    const media = reply?.status === 200 ? matchingAudio(reply.data, song) : undefined;
    if (media) return media;
  }
  return undefined;
}
