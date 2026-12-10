import { CapacitorHttp } from '@capacitor/core';
import type { Song } from '../shared/contracts.js';
import { resolveFishTrack, type FishReply } from '../shared/fish.js';

export type PublicMediaRequest = (url: URL) => Promise<FishReply>;

export function jsonBody(data: unknown, maxLength = 2 * 1024 * 1024): unknown {
  if (typeof data !== 'string') return data;
  if (data.length > maxLength) return undefined;
  try { return JSON.parse(data) as unknown; } catch { return undefined; }
}

async function publicMediaRequest(url: URL): Promise<FishReply> {
  const reply = await CapacitorHttp.get({
    url: url.href, headers: { Accept: 'application/json' }, responseType: 'text',
    connectTimeout: 4_000, readTimeout: 4_000, disableRedirects: true,
    webFetchExtra: { credentials: 'omit', redirect: 'error' },
  });
  return { status: reply.status, data: jsonBody(reply.data, 64 * 1024) };
}

export function resolveMobileFish(song: Song, request = publicMediaRequest): Promise<URL | undefined> {
  return resolveFishTrack(song, request);
}
