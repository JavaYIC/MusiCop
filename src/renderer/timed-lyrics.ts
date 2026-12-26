import { wordProgress, type TimedWord } from '../shared/timed-lyrics.js';
import { longNote } from '../shared/lyric-display.js';
import './timed-lyrics.css';

interface PaintedWord {
  startTime: number;
  duration: number;
  progress: number;
}

const painted = new WeakMap<Element, PaintedWord>();

// Split a cue only when a study annotation boundary falls inside it. The parts
// still use the cue's original time interval, never an estimated line duration.
export function renderWords(
  container: HTMLElement, words: readonly TimedWord[], range?: { start: number; end: number },
): void {
  const fragment = document.createDocumentFragment();
  let position = 0;
  for (const [index, word] of words.entries()) {
    const length = word.text.length;
    const from = range ? Math.max(0, range.start - position) : 0;
    const to = range ? Math.min(length, range.end - position) : length;
    position += length;
    if (to <= from) continue;
    const element = document.createElement('span');
    element.className = 'timed-word';
    if (longNote(word, words[index + 1])) element.classList.add('long-note');
    element.textContent = word.text.slice(from, to);
    const part = from > 0 || to < length;
    const units = part ? Array.from(word.text).length : 1;
    const offset = part ? Array.from(word.text.slice(0, from)).length : 0;
    const width = part ? Array.from(element.textContent).length : 1;
    painted.set(element, {
      startTime: word.startTime + word.duration * offset / units,
      duration: word.duration * width / units,
      progress: 0,
    });
    fragment.append(element);
    if (range && position >= range.end) break;
  }
  clearWords(container);
  container.replaceChildren(fragment);
}

// Live collection follows study-mode rerenders. Only update the glyphs whose
// progress actually changed, including backwards seeks and lyric loops.
export function syncWords(container: HTMLElement, timeSeconds: number): void {
  const spans = container.getElementsByClassName('timed-word');
  if (!spans.length || !Number.isFinite(timeSeconds)) return;
  if (!container.classList.contains('timed-active')) container.classList.add('timed-active');
  const timeMs = timeSeconds * 1000;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i] as HTMLElement;
    const word = painted.get(span);
    if (!word) continue;
    const progress = Math.round(wordProgress(word, timeMs) * 1000);
    if (word.progress === progress) continue;
    span.style.setProperty('--word-progress', progress / 10 + '%');
    const active = progress > 0 && progress < 1000;
    span.classList.toggle('singing', active);
    span.style.setProperty('--word-lift', active ? String(Math.sin(Math.PI * progress / 1000)) : '0');
    word.progress = progress;
  }
}

export function clearWords(container: HTMLElement): void {
  container.classList.remove('timed-active');
}
