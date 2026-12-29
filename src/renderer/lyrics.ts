import type { LyricPreferences, Lyrics, Song, UiAppearance } from '../shared/contracts.js';
import { attachTiming, maxWords, readYrc, type TimedWord } from '../shared/timed-lyrics.js';
import { clearWords, renderWords, syncWords } from './timed-lyrics.js';
import { hasStudyJapanese, LyricsStudy } from './study/index.js';
import { get, localizedMessage, message } from './dom.js';
import { getLanguage, onLanguageChange, type MessageKey } from './i18n.js';

import { alignLyrics, readLrc } from '../shared/lyrics.js';
import type { GenerationInput } from '../shared/lyric-generation.js';
import { activeCue, cueRange, displayCueTimes, displayPunctuation, displayWords, latinLine } from '../shared/lyric-display.js';
import { stageDefaults, type StageSettings } from '../shared/refined.js';
import { LyricMotion } from './refined/lyric-motion.js';
import './refined/lyrics.css';
import './refined/study-rail.css';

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
  private readonly motion = new LyricMotion(this.scroll, () => this.centerActive());
  private stage: Readonly<StageSettings> = stageDefaults;
  private copying = false;
  onLayer?: (key: 'showTranslation' | 'showRomanization' | 'showKaraoke', value: boolean) => void;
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
  private recordingOffsetMs = 0;
  get hasWordTiming(): boolean { return this.hasWords; }
  get timed(): boolean { return this.hasWords && this.stage.showKaraoke; }
  get offset(): number { return (this.stage['lyric-offset'] + this.recordingOffsetMs) / 1000; }
  get hasTimestamps(): boolean { return this.times.length !== 0; }
  get barLines(): readonly DisplayLyric[] { return this.lines; }
  get barTimes(): readonly number[] { return this.times; }
  get copyMode(): boolean { return this.copying; }
  entry(target: HTMLElement): DisplayLyric | undefined { return this.lines[this.elements.indexOf(target)]; }

  configureStage(options: Readonly<StageSettings>): void {
    const previous = this.stage;
    this.stage = options;
    const style = this.scroll.style;
    style.setProperty('--lyric-size', options['lyric-font-size'] + 'px');
    style.setProperty('--romaji-size', options['lyric-romaji-size-em'] + 'em');
    style.setProperty('--translation-size', options['lyric-translation-size-em'] + 'em');
    style.setProperty('--orig-weight', options['original-lyric-bold'] ? '700' : '400');
    style.setProperty('--line-anchor-count', options['current-lyric-alignment-percentage']);
    this.scroll.dataset.karaoke = options['karaoke-animation'];
    this.scroll.dataset.credits = options['lyric-contributors-display'];
    this.scroll.classList.toggle('fade-lines', options['lyric-fade'] && !options['lyric-rotate']);
    this.scroll.classList.toggle('blur-lines', options['lyric-blur']);
    this.scroll.classList.toggle('glow-notes', options['lyric-glow']);
    this.scroll.classList.toggle('center-lines', options['center-lyric'] && options['exclusive-modes'] === 'lyric-only');
    this.translated = options.showTranslation;
    this.pronunciation = options.showRomanization;
    if (previous.showKaraoke && !options.showKaraoke && this.originals[this.active]) clearWords(this.originals[this.active]);
    if (previous['lyric-offset'] !== options['lyric-offset']) this.updateLoopRange();
    this.updateToggles();
    this.sync(this.position);
    this.motion.paint(this.elements, this.active, options);
    this.centerActive(false);
  }

  // Session-only. A change of stream must not edit the user's global preference.
  setRecordingOffset(ms: number): void {
    if (this.recordingOffsetMs === ms) return;
    this.recordingOffsetMs = ms;
    this.updateLoopRange();
    this.sync(this.position);
  }

  private updateLoopRange(): void {
    if (this.looping >= 0) {
      const range = cueRange(this.times, this.looping, this.offset);
      if (range.end > range.start + 0.05) this.repeatLine(range);
      else {
        this.elements[this.looping]?.classList.remove('looping');
        this.looping = -1;
        this.repeatLine();
      }
    }
  }

  toggleWordHighlight(): void {
    if (this.hasWords) this.onLayer?.('showKaraoke', !this.stage.showKaraoke);
  }

  setCopyMode(enabled: boolean): void {
    if (this.copying === enabled) return;
    this.copying = enabled;
    this.scroll.classList.toggle('copy-mode', enabled);
    get('lyric-select-all').hidden = !enabled;
    get('lyric-copy-mode').setAttribute('aria-pressed', String(enabled));
    if (enabled) this.scroll.focus({ preventScroll: true });
    else {
      const selection = getSelection();
      if (selection && this.scroll.contains(selection.anchorNode)) selection.removeAllRanges();
      this.centerActive();
    }
  }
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
    const previous = this.settings;
    this.settings = settings;
    if (this.current && (previous.timedLyrics !== settings.timedLyrics ||
        previous.wordLyrics !== settings.wordLyrics || previous.studyMode !== settings.studyMode ||
        previous.automaticLyrics !== settings.automaticLyrics)) {
      this.show(this.current.lyrics, this.position, this.current.song);
      return;
    }
    // Both annotation layers belong to the same analysis. Rebuilding here
    // would expose the plain lyric and reset the active word and line loop.
    this.updateToggles();
    this.centerActive(false);
  }

  constructor(
    private readonly seek: (time: number) => void,
    private readonly repeatLine: (range?: { start: number; end: number }) => void,
  ) {
    this.updateToggles();
    // Wrapping above a paused line can move it by several screens. Re-anchor
    // after layout without advancing the word clock or interrupting navigation.
    new ResizeObserver(([entry]) => {
      if (entry.contentRect.width && this.hasTimestamps && !this.scroll.querySelector('button:focus-visible')) {
        this.centerActive(false);
      }
    }).observe(this.scroll, { box: 'border-box' });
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
      this.onLayer?.('showTranslation', this.translated);
      this.updateToggles();
    });
    get('lyric-pronunciation-toggle').addEventListener('click', () => {
      this.pronunciation = !this.pronunciation;
      this.onLayer?.('showRomanization', this.pronunciation);
      this.updateToggles();
    });
    get('word-timing-indicator').addEventListener('click', () => this.toggleWordHighlight());
    const copyLabel = () => {
      const zh = getLanguage() === 'zh-CN';
      get('lyric-copy-mode').textContent = zh ? '复制' : 'Copy';
      get('lyric-copy-mode').title = zh ? '复制模式' : 'Copy mode';
      get('lyric-select-all').textContent = zh ? '全选' : 'Select all';
    };
    copyLabel();
    onLanguageChange(copyLabel);
    get('lyric-copy-mode').addEventListener('click', () => this.setCopyMode(!this.copying));
    const selectAll = () => {
      if (!this.elements.length) return;
      this.scroll.focus({ preventScroll: true });
      const range = document.createRange();
      range.setStartBefore(this.elements[0]);
      range.setEndAfter(this.elements[this.elements.length - 1]);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    };
    get('lyric-select-all').addEventListener('click', selectAll);
    this.scroll.addEventListener('keydown', event => {
      if (!this.copying || event.key.toLowerCase() !== 'a' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      selectAll();
    });
    this.scroll.addEventListener('copy', event => {
      const selection = getSelection();
      if (!this.copying || !selection || selection.isCollapsed || !this.scroll.contains(selection.anchorNode)) return;
      const text = selection.toString().replace(/\u00a0/g, '').replace(/\n{3,}/g, '\n\n');
      if (text && event.clipboardData) {
        event.preventDefault();
        event.clipboardData.setData('text/plain', text);
      }
    });
  }

  showStatus(key: MessageKey): void {
    this.motion.reset();
    this.setCopyMode(false);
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
    this.motion.reset();
    this.setCopyMode(false);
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

    this.times = displayCueTimes(timed, this.settings.timedLyrics);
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
    // Reserve the original timings before allocating extra glyphs for long phrases.
    let remaining = maxWords - timed.reduce((count, line) => count + line.words.length, 0);
    for (const line of this.lines) {
      if (line.words) {
        const units = displayWords(line.words, remaining);
        remaining -= units.length - line.words.length;
        line.words = units;
      }
      if (!latinLine(line.text)) continue;
      line.text = displayPunctuation(line.text);
      if (line.words) line.words = line.words.map(word => ({ ...word, text: displayPunctuation(word.text) }));
    }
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
    if (lyrics.credits?.length) {
      const credits = document.createElement('div');
      credits.className = 'lyric-credits';
      credits.tabIndex = 0;
      for (const entry of lyrics.credits) {
        const credit = document.createElement('div');
        credit.textContent = entry.role + ' · ' + entry.name;
        credits.append(credit);
      }
      fragment.append(credits);
    }
    this.scroll.replaceChildren(fragment);
    this.scroll.querySelector('button:enabled')?.setAttribute('tabindex', '0');
    message(this.status);
    this.scroll.hidden = false;
    this.scroll.scrollTop = 0;
    this.updateToggles();
    this.sync(currentTime);
    if (this.japanese && this.settings.studyMode) {
      this.study.render(this.originals, this.lines, song.source === 'netease' ? song.id : '', () => {
        this.sync(this.position);
        this.centerActive(false);
      }, this.onStudyError);
    }
  }

  activeAt(time: number): DisplayLyric {
    const line = this.lines[this.times.length ? activeCue(this.times, time + this.offset) : 0] ?? emptyLine;
    return this.stage.showKaraoke || !line.words ? line : { ...line, words: undefined };
  }

  sync(time: number): void {
    this.position = time;
    const clock = time + this.offset;
    const index = activeCue(this.times, clock);
    if (this.timed && this.lines[index]?.words) syncWords(this.originals[index], clock);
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
    this.motion.paint(this.elements, index, this.stage);
    if (!this.scroll.querySelector('button:focus-visible')) {
      this.centerActive(Boolean(previous) && !(this.timed && this.lines[index]?.words));
    }
  }

  approachNext(rate: number): void {
    const next = this.active + 1;
    if (!this.timed || !this.lines[next]?.words || this.motion.preparing || !(rate > 0)) return;
    const cue = this.times[next];
    const remaining = (cue - (this.position + this.offset)) * 1000 / rate;
    if (remaining > 650 || remaining <= 0) return;
    const current = this.lines[this.active];
    const from = this.times[this.active] ?? 0;
    const end = current?.words?.at(-1);
    const silence = end ? (cue * 1000 - end.startTime - end.duration) / rate : current?.text ? 0 : remaining;
    this.motion.approach(this.elements, next, this.stage, remaining, (cue - from) * 1000 / rate, silence);
  }

  cancelApproach(): void {
    if (this.motion.preparing) this.centerActive(false);
  }

  private updateToggles(): void {
    // Desktop exposes these actions in the lyric context menu. Keep touch targets on iOS.
    const mobile = document.documentElement.dataset.platform === 'ios';
    get('word-timing-indicator').hidden = !mobile || !this.hasWords;
    get('word-timing-indicator').setAttribute('aria-pressed', String(this.stage.showKaraoke));
    get('lyric-copy-mode').hidden = !mobile || this.lines.length === 0;
    this.scroll.classList.toggle('has-times', this.hasTimestamps);
    const studying = this.japanese && this.settings.studyMode;
    get('study-toggle').hidden = !this.japanese;
    get('study-toggle').setAttribute('aria-pressed', String(studying));
    this.scroll.dataset.translation = String(this.translated);
    this.scroll.dataset.pronunciation = String(this.pronunciation);
    this.scroll.dataset.studyReadings = String(studying && this.settings.studyReadings);
    this.scroll.dataset.studyGlosses = String(studying && this.settings.studyGlosses);
    const translation = get<HTMLButtonElement>('lyric-translation-toggle');
    const pronunciation = get<HTMLButtonElement>('lyric-pronunciation-toggle');
    translation.hidden = !this.lines.some(line => line.translation && line.translation !== line.text);
    pronunciation.hidden = studying || !this.lines.some(line => line.pronunciation && line.pronunciation !== line.text);
    translation.setAttribute('aria-pressed', String(this.translated));
    pronunciation.setAttribute('aria-pressed', String(this.pronunciation));
    // Share the 音 slot with the song's own pronunciation outside study mode.
    // Disabled layers keep their saved preferences for the next study session.
    const readings = get<HTMLButtonElement>('study-readings');
    const glosses = get<HTMLButtonElement>('study-glosses');
    readings.hidden = !this.japanese || !pronunciation.hidden;
    glosses.hidden = !this.japanese;
    readings.disabled = glosses.disabled = !studying;
    readings.setAttribute('aria-pressed', String(studying && this.settings.studyReadings));
    glosses.setAttribute('aria-pressed', String(studying && this.settings.studyGlosses));
  }

  private makeLine(entry: DisplayLyric, index: number, time?: number): HTMLElement {
    const line = time === undefined ? document.createElement('div') : document.createElement('button');
    line.className = 'lyric-line';
    if (!entry.text && (this.times[index + 1] - this.times[index]) >= 3) {
      line.classList.add('lyric-gap');
      line.style.setProperty('--gap-duration', (this.times[index + 1] - this.times[index]) + 's');
    }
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
        if (this.copying) return;
        const { start, end } = cueRange(this.times, index, this.offset);
        this.elements[this.looping]?.classList.remove('looping');
        if (event.shiftKey && index !== this.looping && end > start + 0.05) {
          this.looping = index;
          line.classList.add('looping');
          this.repeatLine({ start, end });
        } else {
          this.looping = -1;
          this.repeatLine();
        }
        this.seek(start);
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

  centerActive(animate = true): void {
    this.motion.center(this.elements, this.active, this.stage, animate);
  }
}
