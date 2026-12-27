import { createApp, h, shallowReactive } from 'vue';
import type { UiAppearance } from '../../shared/contracts.js';
import { defaultBar, layoutBar, type BarLine, type BarSettings } from '../../shared/lyric-bar.js';
import { activeCue } from '../../shared/lyric-display.js';
import { fontStack } from '../../shared/refined.js';
import { get } from '../dom.js';
import { getLanguage } from '../i18n.js';
import type { DisplayLyric, LyricsPanel } from '../lyrics.js';
import BarSurface from './BarSurface.vue';
import BarSettingsPanel from './BarSettingsPanel.vue';

type Cover = { primary: string; container: string; text: string };
const noLyrics = /^(?:纯音乐(?:[，,。\s]*敬?请欣赏)?|暂无歌词(?:信息)?|instrumental|no lyrics)[。.!！]?$/iu;

// One mounted surface and one settings preview share appearance, never the playback clock.
export class FloatingLyricBar {
  readonly section = document.createElement('section');
  private readonly host = get('inline-lyric');
  private readonly state = shallowReactive({
    settings: defaultBar, zh: true, timed: true, dark: false, accent: '',
    cover: undefined as Cover | undefined, playerFont: undefined as string | undefined,
  });
  private readonly view = shallowReactive({
    settings: layoutBar(defaultBar), lines: [] as BarLine[], timeMs: 0,
    playing: false, waiting: true, placeholder: '',
  });
  private source?: readonly DisplayLyric[];
  private eligible = false;
  private index = -2;
  private surrounding = false;
  private interlude = Infinity;

  constructor(onChange: (settings: BarSettings) => void) {
    this.section.className = 'appearance-section bar-section';
    const editor = document.createElement('div');
    this.section.append(editor);
    createApp(BarSettingsPanel, { state: this.state, onChange }).mount(editor);
    createApp({ render: () => h(BarSurface, {
      ...this.view, dark: this.state.dark, accent: this.state.accent,
      cover: this.state.cover, playerFont: this.state.playerFont,
    }) }).mount(this.host);
  }

  get visible() { return !this.host.hidden; }

  sync(appearance: UiAppearance, dark: boolean, accent: string, cover?: Cover): void {
    const settings = appearance.lyricBar ?? { ...defaultBar, enabled: appearance.inlineLyrics };
    const stage = appearance.refined;
    const family = stage?.['font-family'];
    this.state.settings = settings;
    this.state.zh = getLanguage() === 'zh-CN';
    this.state.timed = appearance.timedLyrics ?? true;
    this.state.dark = dark;
    this.state.accent = cover?.primary ?? accent;
    this.state.cover = cover;
    this.state.playerFont = stage?.['custom-font'] && typeof family === 'string' ? fontStack(family) : undefined;
    const layout = this.view.settings = layoutBar(settings);
    this.host.dataset.x = layout.positionX;
    this.host.dataset.y = layout.positionY;
    this.host.classList.toggle('bar-attached', layout.attached);
    this.host.classList.toggle('bar-docked', layout.dockCentered);
    this.host.classList.toggle('bar-interactive', !layout.mouseThrough);
  }

  syncPlayback(panel: LyricsPanel, elapsed: number, playing: boolean, title?: string): void {
    const { barLines: source, barTimes: times } = panel;
    const { enabled, hideIfEmpty, surroundingLines, wordAnimation } = this.view.settings;
    if (source !== this.source) {
      this.source = source;
      this.index = -2;
      this.eligible = source.some(({ text }, i) =>
        Number.isFinite(times[i]) && !!text.trim() && !noLyrics.test(text.trim()));
    }
    const hide = !enabled || !title || (hideIfEmpty && !this.eligible);
    if (this.host.hidden !== hide) this.host.hidden = hide;
    if (hide) return;
    const time = elapsed + panel.offset;
    const i = times.length ? activeCue(times, time) : 0;
    const current = source[i];
    if (this.index !== i || surroundingLines !== this.surrounding) {
      this.index = i;
      this.surrounding = surroundingLines;
      const radius = surroundingLines ? 1 : 0;
      const first = Math.max(i - radius, 0);
      this.view.lines = current ? source.slice(first, i + radius + 1).map((line, n) => ({
        ...line, index: first + n, active: first + n === i,
      })) : [];
      const end = current?.words?.reduce((last, w) => Math.max(last, w.startTime + w.duration), 0);
      this.interlude = end && times[i + 1] * 1000 - end >= 2000 ? end + 300 : Infinity;
    }
    const ms = time * 1000;
    this.view.waiting = !times.length || !current?.text.trim() || ms > this.interlude;
    this.view.playing = playing;
    this.view.placeholder = title ?? '';
    if (wordAnimation && current?.words?.length) this.view.timeMs = ms;
  }
}
