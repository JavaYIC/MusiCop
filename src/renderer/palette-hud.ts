import { paletteCards, type PaletteHudApi, type PaletteHudFrame } from '../shared/palette.js';
import { getLanguage, setLanguage, t } from './i18n.js';

declare global {
  interface Window { paletteHud: PaletteHudApi }
}

const api = window.paletteHud;
const strip = document.querySelector<HTMLElement>('#strip')!;
const cards = document.querySelector<HTMLElement>('#cards')!;
let press: { id: number; x: number; y: number; target: Element } | undefined;
let moved = false;
let signature = '';
let feedback: HTMLElement | undefined;
let expiry: number | undefined;
let revision = 0;
let pending: PaletteHudFrame | undefined;
let settle: number | undefined;

function release(cancel: boolean): void {
  if (!press) return;
  const { target, id } = press;
  press = undefined;
  strip.classList.remove('moving');
  api.drag(cancel || !moved ? 'cancel' : 'end');
  if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
}

strip.addEventListener('pointerdown', event => {
  if (press || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
  moved = false;
  const target = event.target.closest('button') ?? strip;
  target.setPointerCapture(event.pointerId);
  press = { id: event.pointerId, x: event.screenX, y: event.screenY, target };
  api.drag('start');
});

function track(event: PointerEvent): void {
  if (!press || event.pointerId !== press.id) return;
  if (!moved && Math.hypot(event.screenX - press.x, event.screenY - press.y) >= 5) {
    moved = true;
    strip.classList.add('moving');
  }
  if (moved) api.drag('move');
}

strip.addEventListener('pointermove', track);
strip.addEventListener('pointerup', event => {
  if (event.pointerId !== press?.id) return;
  track(event);
  release(false);
});
for (const name of ['lostpointercapture', 'pointercancel'] as const) {
  strip.addEventListener(name, event => {
    if (event.pointerId === press?.id) release(true);
  });
}
window.addEventListener('blur', () => release(true));

function clearFeedback(): void {
  window.clearTimeout(expiry);
  feedback?.remove();
  feedback = undefined;
}

async function copy(button: HTMLButtonElement, hex: string): Promise<void> {
  const request = ++revision;
  clearFeedback();
  const ok = await api.copy(hex).catch(() => false);
  if (revision !== request || !button.isConnected) return;
  feedback = document.createElement('span');
  feedback.className = 'feedback';
  feedback.setAttribute('role', 'status');
  feedback.textContent = t(ok ? 'palette.hudCopied' : 'palette.hudCopyFailed');
  button.append(feedback);
  expiry = window.setTimeout(clearFeedback, 1100);
}

function render(frame: PaletteHudFrame): void {
  pending = undefined;
  window.clearTimeout(settle);
  strip.dataset.side = frame.side;
  const next = frame.language + JSON.stringify(frame.colors);
  // Moving between free and docked positions must not replace the pointer-capturing button.
  if (signature === next) return;
  signature = next;
  revision++;
  release(true);
  clearFeedback();
  if (getLanguage() !== frame.language) setLanguage(frame.language);
  document.documentElement.lang = frame.language;
  document.title = 'MusiCop · ' + t('palette.hudTitle');
  cards.setAttribute('aria-label', t('palette.hudTitle'));
  const items = paletteCards(frame.colors);
  cards.replaceChildren(...items.map(({ hex, percent, ink }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', t('palette.hudLabel', { hex, percent }));
    button.style.backgroundColor = hex;
    button.style.color = ink;
    const share = document.createElement('strong');
    share.textContent = percent;
    const code = document.createElement('code');
    code.textContent = hex;
    button.append(share, code);
    button.addEventListener('click', event => {
      if (event.detail === 0 || !moved) void copy(button, hex);
    });
    return button;
  }));
  strip.hidden = !items.length;
}

// A window resize and the palette IPC can arrive in either order. Avoid drawing five codes
// in a one-card viewport, even when several songs are skipped in one native resize.
function receive(frame: PaletteHudFrame): void {
  if (innerWidth >= 16 + frame.colors.length * 47 || !frame.colors.length) return render(frame);
  pending = frame;
  window.clearTimeout(settle);
  settle = window.setTimeout(() => render(frame), 120);
}
window.addEventListener('resize', () => {
  if (pending) receive(pending);
});
const unsubscribe = api.subscribe(receive);
window.addEventListener('pagehide', () => {
  window.clearTimeout(settle);
  release(true);
  clearFeedback();
  unsubscribe();
}, { once: true });
