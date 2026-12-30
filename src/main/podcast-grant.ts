import { discoveryResult } from '../shared/discovery.js';
import { neteaseCdnUrl, neteaseRestriction } from '../shared/netease-stream.js';
import { downloadableEpisode, type DownloadEpisode, type DownloadProblem, type EpisodeKey } from '../shared/podcast-downloads.js';
import { isPodcastDownloadUrl } from './media-proxy.js';

export const maxEpisodeBytes = 1024 * 1024 * 1024;
export class PodcastError extends Error {
  constructor(readonly problem: DownloadProblem) { super(problem); }
}
export interface EpisodeGrant {
  episode: DownloadEpisode;
  url: URL;
  bytes: number;
  digest: string;
}

const object = (input: unknown) => input && typeof input === 'object' && !Array.isArray(input)
  ? input as Record<string, unknown> : {};
const idOf = (value: unknown) => typeof value === 'string' || Number.isSafeInteger(value) ? String(value) : '';
const restricted = (row: Record<string, unknown>) => row.preview || row.freeTrialInfo || row.trial ||
  row.canDownload === false || row.noDownload || row.downloadable === false || row.isPaid === true;

// A program can change its main recording, disappear, or become a paid episode
// between listing, saving and resuming. Never authorize from renderer metadata.
export function publicEpisode(key: EpisodeKey, input: unknown): DownloadEpisode {
  const program = object(input);
  const song = object(program.mainSong);
  const radio = object(program.radio);
  if (idOf(program.id) !== key.programId || idOf(radio.id) !== key.radioId ||
      idOf(song.id) !== key.id || idOf(program.mainTrackId) !== key.id) throw new PodcastError('changed');
  if (radio.radioFeeType !== 0 || program.programFeeType !== 0 || song.fee !== 0 ||
      restricted(program) || restricted(song) || restricted(radio)) throw new PodcastError('restricted');
  const page = discoveryResult({ kind: 'episodes', id: key.radioId, cursor: 0, ascending: false },
    { code: 200, programs: [program] });
  const episode = page.kind === 'episodes' && page.items[0];
  if (!downloadableEpisode(episode) || !episode.album || !episode.durationMs) throw new PodcastError('changed');
  return episode;
}

export function permittedDownload(episode: DownloadEpisode, value: unknown): EpisodeGrant {
  const item = object(Array.isArray(value) && value.length === 1 ? value[0] : value);
  const denial = neteaseRestriction(item.code);
  if (denial?.code === 429) throw new PodcastError('busy');
  if (denial || item.code !== 200 || item.fee !== 0 || restricted(item) || !item.url) throw new PodcastError('restricted');
  if (idOf(item.id) !== episode.id) throw new PodcastError('changed');
  const url = neteaseCdnUrl(item.url);
  if (!url || !isPodcastDownloadUrl(url)) throw new PodcastError('unsafe');
  if (item.type !== 'mp3' || typeof item.size !== 'number' || !Number.isSafeInteger(item.size) ||
      item.size <= 0 || item.size > maxEpisodeBytes ||
      typeof item.md5 !== 'string' || !/^[a-f\d]{32}$/i.test(item.md5)) throw new PodcastError('unsupported');
  return { episode, url, bytes: item.size, digest: item.md5.toLowerCase() };
}
