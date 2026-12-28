import { h, render, type ObjectDirective } from 'vue';
import type { LocalPlaylist, Playlist } from '../shared/contracts.js';
import PlaylistPreview from './components/PlaylistPreview.vue';

type Item = Playlist | LocalPlaylist;
const items = new WeakMap<HTMLElement, Item>();
let current: HTMLElement | undefined;
let visit: AbortController | undefined;
let highlight: HTMLDivElement | undefined;
let fadeTimer: number | undefined;

// Keep one moving highlight per shelf, outside the layout and after the cards
// so the responsive nth-child rules keep counting just the playlists.
function illuminate(card: HTMLElement, pointer?: PointerEvent) {
  const parent = card.parentElement!;
  const rect = card.getBoundingClientRect();
  const box = parent.getBoundingClientRect();
  window.clearTimeout(fadeTimer);
  if (!highlight || highlight.parentElement !== parent) {
    highlight?.remove();
    highlight = document.createElement('div');
    highlight.className = 'hover-highlight';
    highlight.setAttribute('aria-hidden', 'true');
    parent.append(highlight);
  }
  const layer = highlight;
  const pad = card.classList.contains('coast-card') ? 6 : 0;
  layer.style.width = rect.width + 2 * pad + 'px';
  layer.style.height = rect.height + 2 * pad + 'px';
  layer.style.transform = `translate(${rect.left - box.left - pad}px, ${rect.top - box.top - pad}px)`;
  layer.classList.add('shown');
  function point(x: number, y: number) {
    layer.style.setProperty('--mx', x + pad + 'px');
    layer.style.setProperty('--my', y + pad + 'px');
  }
  point(pointer ? pointer.clientX - rect.left : rect.width / 2, pointer ? pointer.clientY - rect.top : rect.height / 2);
  return (event: PointerEvent) => point(event.clientX - rect.left, event.clientY - rect.top);
}

function dismiss() {
  if (!current) return;
  visit?.abort();
  visit = undefined;
  current = undefined;
  highlight?.classList.remove('shown');
  window.clearTimeout(fadeTimer);
  fadeTimer = window.setTimeout(() => {
    highlight?.remove();
    highlight = undefined;
  }, 200);
}

export { dismiss as dismissPlaylistPreview };

function enter(event: PointerEvent | FocusEvent) {
  const card = event.currentTarget as HTMLElement;
  if (current === card) return;
  const pointer = event instanceof PointerEvent ? event : undefined;
  if (pointer && (pointer.pointerType === 'touch' || pointer.buttons)) return;
  if (!pointer && !(event.target as Element).matches(':focus-visible')) return;
  if (current) dismiss();
  current = card;
  visit = new AbortController();
  const { signal } = visit;
  const move = illuminate(card, pointer);
  card.addEventListener('pointermove', move, { signal });
  card.addEventListener('pointerleave', dismiss, { signal });
  card.addEventListener('focusout', e => {
    if (!card.contains(e.relatedTarget as Node | null)) dismiss();
  }, { signal });
  window.addEventListener('scroll', dismiss, { signal, capture: true, passive: true });
  window.addEventListener('resize', dismiss, { signal });
  window.addEventListener('blur', dismiss, { signal });
  document.addEventListener('pointerdown', dismiss, { signal, capture: true });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ' || e.altKey) dismiss();
  }, { signal, capture: true });

  // Routes hide existing views instead of unmounting them.
  const observer = new ResizeObserver(() => { if (!card.getClientRects().length) dismiss(); });
  observer.observe(card);
  const timer = window.setTimeout(() => {
    const item = items.get(card);
    if (!item || !card.isConnected || !card.getClientRects().length) return dismiss();
    const host = document.createElement('div');
    document.body.append(host);
    const triggers = card.matches('button') ? [card] : card.querySelectorAll('button');
    for (const trigger of triggers) trigger.setAttribute('aria-describedby', 'playlist-preview');
    render(h(PlaylistPreview, { item, anchor: card }), host);
    signal.addEventListener('abort', () => {
      for (const trigger of triggers) trigger.removeAttribute('aria-describedby');
      render(null, host);
      host.remove();
    });
  }, 180);
  signal.addEventListener('abort', () => {
    window.clearTimeout(timer);
    observer.disconnect();
  });
}

export const vPlaylistPreview: ObjectDirective<HTMLElement, Item> = {
  mounted(card, { value }) {
    items.set(card, value);
    card.addEventListener('pointerenter', enter);
    card.addEventListener('pointermove', enter);
    card.addEventListener('focusin', enter);
  },
  updated(card, { value, oldValue }) {
    if (current === card && value !== oldValue) dismiss();
    items.set(card, value);
  },
  beforeUnmount(card) {
    if (current === card) dismiss();
    items.delete(card);
    card.removeEventListener('pointerenter', enter);
    card.removeEventListener('pointermove', enter);
    card.removeEventListener('focusin', enter);
  },
};
