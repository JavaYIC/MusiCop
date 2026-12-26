import type { LyricPreferences, Lyrics, Song, UiAppearance } from '../shared/contracts.js';
import { attachTiming, readYrc, type TimedWord } from '../shared/timed-lyrics.js';
import { clearWords, renderWords, syncWords } from './timed-lyrics.js';
import { hasStudyJapanese, LyricsStudy } from './study/index.js';
import { get, localizedMessage, message } from './dom.js';
import type { MessageKey } from './i18n.js';

import { alignLyrics, readLrc } from '../shared/lyrics.js';
import type { GenerationInput } from '../shared/lyric-generation.js';

export interface DisplayLyric {
  text: string;
  translation: string;
  pronunciation: string;
  words?: TimedWord[];
}

export function lyricPreferences(saved: UiAppearance): LyricPreferences {
  return {
    timedLyrics: saved.timedLyrics ?? true, wordLyrics: saved.wordLyrics ?? true,
    studyMode: saved.studyMode ?? false, studyReadings: saved.studyReadings ?? true,
    studyGlosses: saved.studyGlosses ?? true,
    automaticLyrics: saved.automaticLyrics ?? false,
  };
}

const emptyLine: DisplayLyric = { text: '', translation: '', pronunciation: '' };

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
  private readonly study = new LyricsStudy();
  private settings!: LyricPreferences;
  private current?: { song: Song; lyrics: Lyrics };
  private originals: HTMLElement[] = [];
  private japanese = false;
  private position = 0;
  private hasWords = false;
  get timed(): boolean { return this.hasWords; }
  onGenerationInput?: (input?: GenerationInput) => void;

  applyGenerated(input: GenerationInput, yrc: string): void {
    const { song, lyrics } = this.current ?? {};
    if (!song || !lyrics || song.source !== input.source || song.id !== input.id || lyrics.primary !== input.primary) return;
    this.show({ ...lyrics, generatedYrc: yrc }, this.position, song);
  }

  configure(settings: LyricPreferences, change: (patch: Partial<LyricPreferences>) => void, fail: () => void): void {
    this.settings = settings;
    this.onStudyError = fail;
    for (const [id, key] of [['study-toggle', 'studyMode'], ['study-readings', 'studyReadings'],
        ['study-glosses', 'studyGlosses']] as const) {
      get(id).addEventListener('click', () => change({ [key]: !this.settings[key] }));
    }
  }

  private onStudyError = () => {};

  update(settings: LyricPreferences): void {
    this.settings = settings;
    if (this.current) this.show(this.current.lyrics, this.position, this.current.song);
    else this.updateToggles();
  }

  constructor(
    private readonly seek: (time: number) => void,
    private readonly repeatLine: (range?: { start: number; end: number }) => void,
  ) {
    this.updateToggles();
    this.scroll.addEventListener('keydown', event => {
      if (!(event.target instanceof HTMLButtonElement)) return;
      const offset = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (!offset) return;
      event.preventDefault();
      let next = this.elements.indexOf(event.target) + offset;
      while (this.elements[next]?.matches(':disabled')) next += offset;
      this.elements[next]?.focus();
    });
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
    this.onGenerationInput?.();
    this.current = undefined;
    this.study.clear();
    this.originals = [];
    this.japanese = this.hasWords = false;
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

  show(lyrics: Lyrics, currentTime: number, song: Song): void {
    this.study.clear();
    this.current = { song, lyrics };
    const primary = readLrc(lyrics.primary);
    const translation = readLrc(lyrics.translated);
    const pronunciation = readLrc(lyrics.pronunciation ?? '');
    const timing = readYrc(lyrics.yrc ?? '');
    const native = attachTiming(primary.timed, timing);
    const generated = lyrics.generatedYrc ? attachTiming(primary.timed, readYrc(lyrics.generatedYrc)) : [];
    const original = native.map((cue, i) => cue.words.length ? cue : generated[i] ?? cue);
    const timed = original.length ? original : translation.timed.map(line => ({ ...line, words: [] }));
    const plain = primary.plain.length ? primary.plain : translation.plain;
    if (!timed.some((line) => line.text) && !plain.length) {
      this.showStatus('lyrics.empty');
      return;
    }

    this.times = timed.map((line, i) => {
      const first = line.words[0]?.startTime / 1000;
      return this.settings.timedLyrics && first < line.time && first > (timed[i - 1]?.time ?? -1) ? first : line.time;
    });
    this.repeatLine();
    this.active = -1;
    this.looping = -1;
    const closestTranslation = alignLyrics(original.length ? translation.timed : []);
    const closestPronunciation = alignLyrics(pronunciation.timed);
    this.lines = timed.length ? timed.map((line) => ({
      text: line.text,
      words: this.settings.timedLyrics && line.words.length ? line.words : undefined,
      translation: line.text ? closestTranslation(line.time) : '',
      pronunciation: line.text ? closestPronunciation(line.time) : '',
    })) : plain.map((line, index) => ({
      text: line, translation: primary.plain.length ? (translation.plain[index] ?? '') : '',
      pronunciation: pronunciation.plain[index] ?? '',
    }));
    this.originals = [];
    this.hasWords = this.lines.some(line => line.words?.length);
    this.onGenerationInput?.(this.settings.timedLyrics && !this.hasWords && primary.timed.some(line => line.text) &&
      song.durationMs > 0 && song.source !== 'demo' ? {
        id: song.id, source: song.source, title: song.title, artist: song.artist,
        durationMs: song.durationMs, primary: lyrics.primary,
      } : undefined);
    this.japanese = this.settings.wordLyrics && hasStudyJapanese(song.title, this.lines);
    this.elements = this.lines.map((line, index) => this.makeLine(line, index, this.times[index]));

    const fragment = document.createDocumentFragment();
    for (const element of this.elements) fragment.append(element);
    this.scroll.replaceChildren(fragment);
    this.scroll.querySelector('button:enabled')?.setAttribute('tabindex', '0');
    message(this.status);
    this.scroll.hidden = false;
    this.scroll.scrollTop = 0;
    this.updateToggles();
    this.sync(currentTime);
    if (this.japanese && this.settings.studyMode) {
      this.study.render(this.originals, this.lines, song.source === 'netease' ? song.id : '', {
        readings: this.settings.studyReadings, glosses: this.settings.studyGlosses,
      }, () => {
        this.sync(this.position);
        this.centerActive();
      }, this.onStudyError);
    }
  }

  activeAt(time: number): DisplayLyric {
    return this.lines[this.times.length ? this.indexAt(time) : 0] ?? emptyLine;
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
    this.position = time;
    const index = this.indexAt(time);
    if (this.lines[index]?.words) syncWords(this.originals[index], time);
    if (index === this.active) return;
    if (this.originals[this.active]) clearWords(this.originals[this.active]);
    const previous = this.elements[this.active];
    previous?.classList.remove('active');
    previous?.removeAttribute('aria-current');
    this.active = index;
    const line = this.elements[index];
    line?.classList.add('active');
    line?.setAttribute('aria-current', 'true');
    if (line instanceof HTMLButtonElement && !line.disabled) {
      this.scroll.querySelector('button[tabindex="0"]')?.setAttribute('tabindex', '-1');
      line.tabIndex = 0;
    }
    if (!this.scroll.querySelector('button:focus-visible')) this.centerActive();
  }

  private updateToggles(): void {
    get('word-timing-indicator').hidden = !this.hasWords;
    const studying = this.japanese && this.settings?.studyMode;
    get('study-toggle').hidden = !this.japanese;
    get('study-toggle').setAttribute('aria-pressed', String(Boolean(studying)));
    get('study-readings').hidden = get('study-glosses').hidden = !studying;
    get('study-readings').setAttribute('aria-pressed', String(this.settings?.studyReadings ?? true));
    get('study-glosses').setAttribute('aria-pressed', String(this.settings?.studyGlosses ?? true));
    this.scroll.dataset.translation = String(this.translated);
    this.scroll.dataset.pronunciation = String(this.pronunciation);
    const translation = get<HTMLButtonElement>('lyric-translation-toggle');
    const pronunciation = get<HTMLButtonElement>('lyric-pronunciation-toggle');
    translation.hidden = !this.lines.some(line => line.translation && line.translation !== line.text);
    pronunciation.hidden = studying || !this.lines.some(line => line.pronunciation && line.pronunciation !== line.text);
    translation.setAttribute('aria-pressed', String(this.translated));
    pronunciation.setAttribute('aria-pressed', String(this.pronunciation));
  }

  private makeLine(entry: DisplayLyric, index: number, time?: number): HTMLElement {
    const line = time === undefined ? document.createElement('div') : document.createElement('button');
    line.className = 'lyric-line';
    const original = document.createElement('span');
    original.className = 'lyric-original';
    if (entry.words) renderWords(original, entry.words);
    else original.textContent = entry.text || '\u00a0';
    line.append(original);
    this.originals.push(original);
    if (line instanceof HTMLButtonElement && time !== undefined) {
      line.type = 'button';
      line.tabIndex = index === 0 ? 0 : -1;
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
