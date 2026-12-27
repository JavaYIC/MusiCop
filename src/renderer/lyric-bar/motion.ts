import type { BarLine } from '../../shared/lyric-bar.js';
import { singleVocal } from '../../shared/lyric-display.js';

interface Glyph {
  text: string;
  start: number;
  end: number;
  onset: number;
  release: number;
}

const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

// Timed words use the same absolute millisecond clock as YRC and SOFA.
// Divide each interval without rounding so a long run stays in sync.
export function timedGlyphs(words: BarLine['words']): Glyph[] {
  const result: Glyph[] = [];
  for (const word of words ?? []) {
    if (!word.text || !Number.isFinite(word.startTime) || !Number.isFinite(word.duration)) continue;
    const units = segmenter
      ? Array.from(segmenter.segment(word.text), item => item.segment)
      : Array.from(word.text);
    const group = singleVocal(word.text);
    const duration = Math.max(0, word.duration);
    // Lyrics often include a trailing space in each word. Keep it in the
    // text but don't spend part of a held note animating an invisible glyph.
    const count = units.reduce((n, unit) => n + Number(!!unit.trim()), 0);
    const step = duration / Math.max(count, 1);
    let index = 0;
    for (const text of units) {
      const start = word.startTime + index * step;
      if (text.trim()) index++;
      const end = word.startTime + index * step;
      result.push({ text, start, end,
        onset: group && end > start ? word.startTime : start,
        release: group && end > start ? word.startTime + duration : end,
      });
    }
  }
  return result;
}

// Keep DOM mutations local to characters whose highlights actually change.
// Reading the clock directly also handles pause, a backwards seek and lyric loops.
export function followGlyphs(strip: HTMLElement, cue: readonly Glyph[]) {
  const nodes = Array.from(strip.children) as HTMLElement[];
  const previous = new Float64Array(nodes.length).fill(-1);
  const voiced = new Uint8Array(nodes.length);
  const viewport = strip.parentElement!;
  let focused = -1;
  let width = -1;
  return (clock: number, overflow: boolean, contentWidth: number) => {
    let focus = -1, lastStarted = -1;
    for (let i = 0; i < cue.length; i++) {
      const { start, end, onset, release } = cue[i];
      const ratio = clock < start ? 0 : clock >= end ? 1 : (clock - start) / (end - start);
      const moving = ratio > 0 && ratio < 1;
      if (clock >= start && end > start) lastStarted = i;
      if (moving && focus < 0) focus = i;
      const active = clock >= onset && clock < release;
      if (previous[i] < 0 || voiced[i] !== Number(active)) {
        nodes[i].classList.toggle('is-voiced', active);
        voiced[i] = Number(active);
      }
      if (previous[i] === ratio) continue;
      const node = nodes[i];
      node.dataset.progress = ratio.toFixed(3);
      node.classList.toggle('is-active', moving);
      node.classList.toggle('is-sung', ratio === 1);
      node.style.setProperty('--char-progress', (100 * ratio).toFixed(3) + '%');
      node.style.setProperty('--mc-pulse', moving ? String(Math.sin(Math.PI * ratio)) : '0');
      previous[i] = ratio;
    }
    if (focus < 0) focus = lastStarted;
    if (!overflow) {
      if (focused >= 0) viewport.scrollLeft = 0;
      focused = -1;
      return;
    }
    if (focus < 0) {
      viewport.scrollLeft = 0;
      focused = -1;
      return;
    }
    if (focus === focused && contentWidth === width) return;
    const glyph = nodes[focus];
    viewport.scrollLeft = glyph.offsetLeft + (glyph.offsetWidth - viewport.clientWidth) / 2;
    focused = focus;
    width = contentWidth;
  };
}
