import type { LocalPlaylist, Playlist, Song } from '../shared/contracts.js';
import { cloudSongId } from '../shared/favorites.js';
import type { FavoriteView, HeartState } from './favorites.js';
import { heartLabel } from './heart.js';
import type { MessageKey } from './i18n.js';

export interface TrackAnchor {
  song: Song;
  index: number;
  trigger: HTMLElement;
  point?: { x: number; y: number };
}

export type TrackAction = 'play' | 'next' | 'queue' | 'audio' | 'lyrics' | 'generate' |
  'favorite' | 'create' | 'remove' | 'dislike' |
  { local: LocalPlaylist } | { cloud: Playlist; owner: string };

export interface TrackMenuControls {
  podcasts?: import('./discovery/podcast-downloads.js').PodcastControls;
  favorites(): FavoriteView;
  local(song: Song): boolean;
  lists(): readonly LocalPlaylist[];
  disliked(song: Song): boolean;
  generating(): boolean;
  savingCloud(): boolean;
  run(action: Exclude<TrackAction, 'play' | 'queue' | 'audio' | 'favorite'>, anchor: TrackAnchor): void;
}

// Reflect the exact effect of Favorites.toggle, including the cases where a
// click opens the manager or checks the account instead of writing anything.
export function favoritePresentation(song: Song, heart: HeartState, here: boolean,
  view: Pick<FavoriteView, 'mode' | 'accountUnknown'>): { label: MessageKey; hint?: MessageKey } {
  if (heart === 'busy') return { label: 'fav.busy' };
  if (heart === 'unsupported') return { label: 'app.favorite', hint: 'track.noId' };
  if (heart === 'unknown') {
    return view.mode === 'both' && !here && !view.accountUnknown
      ? { label: 'app.favorite', hint: 'track.hereFirst' }
      : { label: 'track.check', hint: 'track.pending' };
  }
  if (heart === 'partial') return { label: 'track.manage', hint: here ? 'track.onlyLocal' : 'track.onlyCloud' };
  if (view.mode === 'both' && cloudSongId(song)) {
    return { label: heart === 'saved' ? 'track.manage' : 'app.favorite', hint: 'track.both' };
  }
  return { label: heartLabel(heart), hint: view.mode === 'cloud' ? 'track.cloud' : 'track.local' };
}
