import { CapacitorHttp } from '@capacitor/core';
import type { Song } from '../shared/contracts.js';
import { resolveFishTrack, type FishReply } from '../shared/fish.js';

export type PublicMediaRequest = (url: URL, signal?: AbortSignal) => Promise<FishReply>;

export function jsonBody(data: unknown, maxLength = 2 * 1024 * 1024): unknown {
  if (typeof data !== 'string') return data;
  if (data.length > maxLength) return undefined;
  try { return JSON.parse(data) as unknown; } catch { return undefined; }
}

export async function publicMediaRequest(url: URL, signal?: AbortSignal): Promise<FishReply> {
  const reply = await CapacitorHttp.get({
    url: url.href, headers: { Accept: 'application/json' }, responseType: 'text',
    connectTimeout: 4_000, readTimeout: 4_000, disableRedirects: true,
    webFetchExtra: { credentials: 'omit', redirect: 'error', signal },
  });
  return { status: reply.status, data: jsonBody(reply.data, 128 * 1024) };
}

export function resolveMobileFish(song: Song, request = publicMediaRequest, signal?: AbortSignal): Promise<URL | undefined> {
  return resolveFishTrack(song, url => request(url, signal), signal);
}
