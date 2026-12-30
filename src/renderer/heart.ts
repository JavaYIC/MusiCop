import type { HeartState } from './favorites.js';
import { t, type MessageKey } from './i18n.js';

export function heartLabel(state: HeartState, title?: string): MessageKey {
  switch (state) {
    case 'saved': return title ? 'app.unfavoriteTrack' : 'app.unfavorite';
    case 'empty': return title ? 'app.favoriteTrack' : 'app.favorite';
    default: return `fav.${state}`;
  }
}

export function heartAttributes(state: HeartState, title: string) {
  const text = t(heartLabel(state, title), { title });
  const label = state === 'empty' || state === 'saved' ? text : title + ' · ' + text;
  return {
    title: label,
    'aria-label': label,
    'aria-pressed': heartPressed(state),
    'data-heart': state,
    disabled: state === 'busy',
  };
}

export function heartPressed(state: HeartState): 'mixed' | 'true' | 'false' {
  if (state === 'partial' || state === 'unknown' || state === 'busy') return 'mixed';
  return state === 'saved' ? 'true' : 'false';
}
