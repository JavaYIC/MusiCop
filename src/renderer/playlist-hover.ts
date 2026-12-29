import { h, render, type ObjectDirective } from 'vue';
import type { LocalPlaylist, Playlist } from '../shared/contracts.js';
import PlaylistPreview from './components/PlaylistPreview.vue';

type Item = Playlist | LocalPlaylist;
const items = new WeakMap<HTMLElement, Item>();
let current: HTMLElement | undefined;
let visit: AbortController | undefined;

function dismiss() {
  if (!current) return;
  visit?.abort();
  visit = undefined;
  current = undefined;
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
  card.addEventListener('pointerleave', dismiss, { signal });
  card.addEventListener('focusout', e => {
    if (!card.contains(e.relatedTarget as Node | null)) dismiss();
  }, { signal });
  // Scroll events can arrive after the pointer has already landed on a
  // newly exposed row. Dismiss only when the anchor actually moved.
  const entered = card.getBoundingClientRect();
  window.addEventListener('scroll', () => {
    const now = card.getBoundingClientRect();
    if (now.top !== entered.top || now.left !== entered.left) dismiss();
  }, { signal, capture: true, passive: true });
  window.addEventListener('resize', dismiss, { signal });
  window.addEventListener('blur', dismiss, { signal });
  document.addEventListener('pointerdown', dismiss, { signal, capture: true });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ' || e.altKey) dismiss();
  }, { signal, capture: true });

  // Routes hide existing views instead of unmounting them.
  const observer = new ResizeObserver(() => { if (!card.getClientRects().length) dismiss(); });
  observer.observe(card);
  // Skip a pointer that merely crossed the card within this frame.
  const frame = requestAnimationFrame(() => {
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
  });
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame);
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
