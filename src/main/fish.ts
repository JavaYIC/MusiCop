import type { Song } from '../shared/contracts.js';
import { resolveFishTrack } from '../shared/fish.js';
import { readPublicJson } from './public-https.js';

export function resolveFishAudio(song: Song): Promise<URL | undefined> {
  return resolveFishTrack(song, (url) => readPublicJson(url, { maxBytes: 64 * 1024, timeoutMs: 4_000 }));
}
