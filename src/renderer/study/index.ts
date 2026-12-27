import type { TimedWord } from '../../shared/timed-lyrics.js';
import { renderWords } from '../timed-lyrics.js';
import type { StudyInput, StudyResponse, StudyRequest, StudyBlock } from './engine/index.js';
import './study.css';

export { hasStudyJapanese } from './language.js';

type Line = StudyInput & { words?: readonly TimedWord[] };
type Options = { readings: boolean; glosses: boolean };

function span(name: string, text?: string): HTMLSpanElement {
  const element = document.createElement('span');
  element.className = name;
  if (text) element.textContent = text;
  return element;
}

function layout(blocks: StudyBlock[], line: Line, options: Options): DocumentFragment {
  const content = document.createDocumentFragment();
  const timed = line.words?.map(word => word.text).join('') === line.text ? line.words : undefined;
  let offset = 0;
  for (const block of blocks) {
    const group = span('study-block');
    const surface = span('study-surface');
    group.append(surface);
    if (block.lookup) {
      group.dataset.studyWord = block.text;
      group.dataset.studyLookup = block.lookup;
    }
    const showReading = options.readings && block.units.some(unit => unit.romaji);
    for (const unit of block.units) {
      const part = span('study-unit');
      if (showReading) {
        const reading = span('study-reading', unit.romaji);
        reading.lang = 'ja-Latn';
        part.append(reading);
      }
      const glyph = span('study-glyph', unit.text);
      const end = offset + unit.text.length;
      if (timed) renderWords(glyph, timed, { start: offset, end });
      offset = end;
      part.append(glyph);
      surface.append(part);
    }
    if (options.glosses && block.gloss) {
      const gloss = span('study-gloss', block.gloss);
      gloss.lang = 'zh-CN';
      group.append(gloss);
    }
    content.append(group);
  }
  return content;
}

function enableLookup(signal: AbortSignal): void {
  const tip = document.createElement('div');
  tip.id = 'study-tooltip';
  tip.setAttribute('role', 'tooltip');
  let hovered: HTMLElement | null = null;
  const hide = () => {
    hovered?.removeAttribute('data-study-hover');
    hovered?.removeAttribute('aria-describedby');
    tip.remove();
  };
  const show = () => {
    if (!hovered?.isConnected || !hovered.dataset.studyLookup || tip.isConnected) return;
    tip.textContent = hovered.dataset.studyLookup;
    hovered.setAttribute('data-study-hover', '');
    hovered.setAttribute('aria-describedby', tip.id);
    document.body.append(tip);
    const box = hovered.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const x = Math.min(innerWidth - width - 8, box.left + (box.width - width) / 2);
    const y = box.top > height + 12 ? box.top - height - 6 : Math.min(box.bottom + 6, innerHeight - height - 8);
    tip.style.left = Math.max(8, x) + 'px';
    tip.style.top = Math.max(8, y) + 'px';
  };
  const reset = () => { hide(); hovered = null; };
  const scroll = document.getElementById('lyrics-scroll')!;
  let shiftHeld = false;
  const wordAtPointer = () => scroll.querySelector<HTMLElement>('[data-study-word]:hover');
  scroll.addEventListener('pointerover', event => {
    const current = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-study-word]') : null;
    if (hovered !== current) {
      hide();
      hovered = current;
    }
    shiftHeld = event.shiftKey;
    if (shiftHeld) show();
  }, { signal });
  scroll.addEventListener('pointerleave', reset, { signal });
  // A pending scroll event can arrive after pointerover on the newly centered
  // line. Recheck the actual glyph instead of trusting the previous position.
  scroll.addEventListener('scroll', () => {
    reset();
    if (shiftHeld) {
      hovered = wordAtPointer();
      show();
    }
  }, { signal });
  window.addEventListener('keydown', event => {
    if (event.key === 'Shift') {
      shiftHeld = true;
      hovered = wordAtPointer();
      show();
    }
    if (event.key === 'Escape') { shiftHeld = false; hide(); }
  }, { signal });
  window.addEventListener('keyup', event => { if (event.key === 'Shift') { shiftHeld = false; hide(); } }, { signal });
  window.addEventListener('blur', () => { shiftHeld = false; reset(); }, { signal });
  window.addEventListener('resize', reset, { signal });
  signal.addEventListener('abort', reset, { once: true });
}

export class LyricsStudy {
  private sequence = 0;
  private worker?: Worker;
  private lookup?: AbortController;
  private timer?: number;

  clear(): void {
    this.sequence++;
    this.lookup?.abort();
    this.lookup = undefined;
    if (!this.worker) return;
    this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
    window.clearTimeout(this.timer);
    // Fast song switches and reading/gloss toggles can reuse the index.
    this.timer = window.setTimeout(() => this.dispose(), 15_000);
  }

  private dispose(): void {
    this.worker?.terminate();
    this.worker = undefined;
    window.clearTimeout(this.timer);
  }

  render(
    originals: readonly HTMLElement[], lines: readonly Line[], songId: string,
    options: Options, onReady: () => void, onError: () => void,
  ): void {
    this.clear();
    // Lyrics can come from an untrusted catalogue. Keep oversized payloads in
    // their plain rendering rather than allocating unbounded tables and DOM.
    if (lines.length !== originals.length || lines.length > 1_000 ||
        lines.reduce((size, line) => size + line.text.length, 0) > 18_000) {
      onError();
      return;
    }
    const id = this.sequence;
    const fail = () => {
      if (this.sequence !== id) return;
      this.dispose();
      onError();
    };
    try {
      this.worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(fail, 30_000);
      this.worker.onerror = this.worker.onmessageerror = fail;
      this.worker.onmessage = (event: MessageEvent<StudyResponse>) => {
        if (id !== event.data.id || id !== this.sequence) return;
        const rows = event.data.rows;
        if (!rows || !rows.some(row => row?.length)) return fail();
        window.clearTimeout(this.timer);
        const cells = rows.map((blocks, i) => blocks && layout(blocks, lines[i], options));
        cells.forEach((cell, i) => {
          if (!cell) return;
          originals[i].replaceChildren(cell);
          originals[i].classList.add('is-studying');
        });
        this.lookup = new AbortController();
        enableLookup(this.lookup.signal);
        onReady();
      };
      const request: StudyRequest = {
        id, songId,
        lines: lines.map(({ text, pronunciation }) => ({
          text: text.length <= 256 ? text : '',
          pronunciation: pronunciation && pronunciation.length <= 768 ? pronunciation : undefined,
        })),
      };
      this.worker.postMessage(request);
    } catch {
      fail();
    }
  }
}
