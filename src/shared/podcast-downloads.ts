import type { Song } from './contracts.js';

export type EpisodeKey = { id: string; radioId: string; programId: string };
export type DownloadEpisode = Song & EpisodeKey & { source: 'podcast' };
export const podcastBatchLimit = 100;
export const downloadProblems = ['restricted', 'changed', 'unsupported', 'network', 'busy', 'storage',
  'integrity', 'missing', 'conflict', 'unsafe'] as const;
export type DownloadProblem = typeof downloadProblems[number];
export type DownloadStatus = 'queued' | 'checking' | 'downloading' | 'verifying' | 'paused' | 'failed' | 'completed';

export interface EpisodeDownload {
  episode: DownloadEpisode;
  status: DownloadStatus;
  received: number;
  total: number;
  problem?: DownloadProblem;
}
export interface DownloadShelf {
  revision: number;
  folder: string;
  items: EpisodeDownload[];
  cancelled?: boolean;
}
export type DownloadAction =
  | { type: 'list' | 'choose' | 'open' | 'pauseAll' | 'resumeAll' }
  | { type: 'add'; episodes: DownloadEpisode[] }
  | { type: 'pause' | 'resume' | 'retry' | 'cancel' | 'reveal' | 'forget'; id: string };

export interface PodcastDownloads {
  podcastDownloads(action: DownloadAction): Promise<DownloadShelf>;
}
export type DownloadUpdate = { revision: number; id: string; state: Omit<EpisodeDownload, 'episode'> };

export function episodeKey(value: unknown): EpisodeKey | undefined {
  if (!value || typeof value !== 'object') return;
  const { id, radioId, programId } = value as Partial<EpisodeKey>;
  const valid = (field: unknown): field is string => typeof field === 'string' && /^[1-9]\d{0,19}$/.test(field);
  if (valid(id) && valid(radioId) && valid(programId)) return { id, radioId, programId };
}

export function downloadableEpisode(value: unknown): value is DownloadEpisode {
  return (value as Song | null)?.source === 'podcast' && !!episodeKey(value);
}
