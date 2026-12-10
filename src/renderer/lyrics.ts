import type { Lyrics } from '../shared/contracts.js';
import { get, localizedMessage, message } from './dom.js';
import type { MessageKey } from './i18n.js';

interface TimedLine {
  time: number;
  text: string;
}

export interface DisplayLyric {
  text: string;
  translation: string;
  pronunciation: string;
}

const emptyLine: DisplayLyric = { text: '', translation: '', pronunciation: '' };
const offsetPattern = /^\[offset\s*:\s*([+-]?\d+)\]$/im;
const metadataPattern = /^\[[a-z]+:[^\]]*\]\s*$/i;

function readLrc(lrc: string): { timed: TimedLine[]; plain: string[] } {
  const lines = lrc.split(/\r?\n/);
  const offset = Number(lrc.match(offsetPattern)?.[1] ?? 0) / 1000;
  const timed: TimedLine[] = [];
  const plain: string[] = [];
  for (const value of lines) {
    const line = value.trim();
    if (!line || metadataPattern.test(line)) continue;
    const pattern = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    const stamps = [...line.matchAll(pattern)];
    const text = line.replace(pattern, '').trim();
    if (!stamps.length) {
      if (text) plain.push(text);
      continue;
    }
    for (const stamp of stamps) {
      const fraction = stamp[3] ? Number(`0.${stamp[3]}`) : 0;
      const time = Math.max(0, Number(stamp[1]) * 60 + Number(stamp[2]) + fraction + offset);
      timed.push({ time, text });
    }
  }
  return { timed: timed.sort((a, b) => a.time - b.time), plain };
}

export class LyricsPanel {
  private readonly status = get('lyrics-message');
  private readonly scroll = get('lyrics-scroll');
  private elements: HTMLElement[] = [];
  private times: number[] = [];
  private lines: DisplayLyric[] = [];
  private active = -1;
  private looping = -1;
  private translated = true;
  private pronunciation = false;

  constructor(
    private readonly seek: (time: number) => void,
    private readonly repeatLine: (range?: { start: number; end: number }) => void,
  ) {
    get('lyric-translation-toggle').addEventListener('click', () => {
      this.translated = !this.translated;
      this.updateToggles();
    });
    get('lyric-pronunciation-toggle').addEventListener('click', () => {
      this.pronunciation = !this.pronunciation;
      this.updateToggles();
    });
  }

  showStatus(key: MessageKey): void {
    this.active = -1;
    this.times = [];
    this.elements = [];
    this.lines = [];
    this.looping = -1;
    this.repeatLine();
    this.updateToggles();
    this.scroll.replaceChildren();
    this.scroll.hidden = true;
    localizedMessage(this.status, key);
  }

  show(lyrics: Lyrics, currentTime: number): void {
    const primary = readLrc(lyrics.primary);
    const translation = readLrc(lyrics.translated);
    const pronunciation = readLrc(lyrics.pronunciation ?? '');
    const timed = primary.timed.length ? primary.timed : translation.timed;
    const plain = primary.plain.length ? primary.plain : translation.plain;
    if (!timed.some((line) => line.text) && !plain.length) {
      this.showStatus('lyrics.empty');
      return;
    }

    this.times = timed.map((line) => line.time);
    this.active = -1;
    this.looping = -1;
    const closestTranslation = this.align(primary.timed.length ? translation.timed : []);
    const closestPronunciation = this.align(pronunciation.timed);
    this.lines = timed.length ? timed.map((line) => ({
      text: line.text,
      translation: closestTranslation(line.time),
      pronunciation: closestPronunciation(line.time),
    })) : plain.map((line, index) => ({
      text: line, translation: primary.plain.length ? (translation.plain[index] ?? '') : '',
      pronunciation: pronunciation.plain[index] ?? '',
    }));
    this.elements = this.lines.map((line, index) => this.makeLine(line, index, this.times[index]));

    this.scroll.replaceChildren(...this.elements);
    message(this.status);
    this.scroll.hidden = false;
    this.scroll.scrollTop = 0;
    this.updateToggles();
    this.sync(currentTime);
  }

  activeAt(time: number): DisplayLyric {
    return this.lines[this.indexAt(time)] ?? this.lines.find(line => !this.times.length && line.text) ?? emptyLine;
  }

  private indexAt(time: number): number {
    let low = 0;
    let high = this.times.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.times[middle] <= time) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  }

  sync(time: number): void {
    const index = this.indexAt(time);
    if (index === this.active) return;
    const previous = this.elements[this.active];
    previous?.classList.remove('active');
    previous?.removeAttribute('aria-current');
    this.active = index;
    const line = this.elements[index];
    line?.classList.add('active');
    line?.setAttribute('aria-current', 'true');
    this.centerActive();
  }

  private align(lines: TimedLine[]): (time: number) => string {
    let index = 0;
    return (time) => {
      while (lines[index + 1] && Math.abs(lines[index + 1].time - time) < Math.abs(lines[index].time - time)) {
        index += 1;
      }
      const match = lines[index];
      return match && Math.abs(match.time - time) <= 0.25 ? match.text : '';
    };
  }

  private updateToggles(): void {
    this.scroll.dataset.translation = String(this.translated);
    this.scroll.dataset.pronunciation = String(this.pronunciation);
    const translation = get<HTMLButtonElement>('lyric-translation-toggle');
    const pronunciation = get<HTMLButtonElement>('lyric-pronunciation-toggle');
    translation.hidden = !this.lines.some(line => line.translation && line.translation !== line.text);
    pronunciation.hidden = !this.lines.some(line => line.pronunciation && line.pronunciation !== line.text);
    translation.setAttribute('aria-pressed', String(this.translated));
    pronunciation.setAttribute('aria-pressed', String(this.pronunciation));
  }

  private makeLine(entry: DisplayLyric, index: number, time?: number): HTMLElement {
    const line = time === undefined ? document.createElement('div') : document.createElement('button');
    line.className = 'lyric-line';
    line.textContent = entry.text || '\u00a0';
    if (line instanceof HTMLButtonElement && time !== undefined) {
      line.type = 'button';
      if (entry.text) line.addEventListener('click', (event) => {
        const end = this.times[index + 1] ?? Number.POSITIVE_INFINITY;
        this.elements[this.looping]?.classList.remove('looping');
        if (event.shiftKey && index !== this.looping && end > time + 0.05) {
          this.looping = index;
          line.classList.add('looping');
          this.repeatLine({ start: time, end });
        } else {
          this.looping = -1;
          this.repeatLine();
        }
        this.seek(time);
      });
      else line.disabled = true;
    }
    for (const name of ['pronunciation', 'translation'] as const) {
      if (!entry[name] || entry[name] === entry.text) continue;
      const detail = document.createElement('span');
      detail.className = 'lyric-' + name;
      detail.textContent = entry[name];
      line.append(detail);
    }
    return line;
  }

  centerActive(): void {
    const line = this.elements[this.active];
    if (!line || this.scroll.offsetHeight === 0) return;
    const top = line.getBoundingClientRect().top - this.scroll.getBoundingClientRect().top;
    this.scroll.scrollTo({
      top: this.scroll.scrollTop + top - (this.scroll.clientHeight - line.offsetHeight) / 2,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }
}
