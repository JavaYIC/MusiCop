import type { DesktopLyricsState, DesktopOffsetChange } from '../shared/contracts.js';
import { get } from './dom.js';
import { isLanguage, localize, setLanguage } from './i18n.js';

declare global {
  interface Window {
    desktopLyrics: {
      state(): Promise<DesktopLyricsState | undefined>;
      onState(listener: (state: DesktopLyricsState) => void): () => void;
      adjust(change: DesktopOffsetChange): Promise<void>;
      close(): Promise<void>;
    };
  }
}

const api = window.desktopLyrics;
const card = get('lyric-card');
const line = get('line');
const translation = get('translation');
const waiting = get('waiting');
const offset = get('offset');

function render(snapshot: DesktopLyricsState): void {
  if (isLanguage(snapshot.language)) setLanguage(snapshot.language);
  document.documentElement.dataset.theme = snapshot.theme;
  if (snapshot.accent) document.documentElement.style.setProperty('--accent', snapshot.accent);
  else document.documentElement.style.removeProperty('--accent');
  card.title = snapshot.title;
  line.textContent = snapshot.line;
  line.hidden = !snapshot.line;
  translation.textContent = snapshot.translation;
  translation.hidden = !snapshot.line || !snapshot.translation || snapshot.translation === snapshot.line;
  waiting.hidden = Boolean(snapshot.line);
  const seconds = snapshot.offsetMs / 1000;
  localize(offset, 'lyrics.seconds', { seconds: (seconds > 0 ? '+' : '') + seconds.toFixed(1) });
}

function adjust(change: DesktopOffsetChange): void {
  void api.adjust(change).catch(() => {});
}

function close(): void {
  void api.close().catch(() => {});
}

get('offset-minus').addEventListener('click', () => adjust(-100));
get('offset-plus').addEventListener('click', () => adjust(100));
get('offset-reset').addEventListener('click', () => adjust('reset'));
get('hide-lyrics').addEventListener('click', close);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });

let receivedUpdate = false;
const disconnect = api.onState((snapshot) => {
  receivedUpdate = true;
  render(snapshot);
});
window.addEventListener('pagehide', disconnect, { once: true });
void api.state().then((snapshot) => {
  if (snapshot && !receivedUpdate) render(snapshot);
}).catch(() => {});
