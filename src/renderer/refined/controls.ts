import type { RendererMusicApi } from '../../shared/contracts.js';
import { stageDefaults, type StageSettings } from '../../shared/refined.js';
import { formatTime, get } from '../dom.js';
import { getLanguage, onLanguageChange, t } from '../i18n.js';
import type { Player } from '../player.js';
import './controls.css';
import './titlebar.css';
import './transport.css';

export class StageControls {
  private readonly root = document.documentElement;
  private readonly fullscreen = get('stage-fullscreen');
  private readonly mobile = this.root.dataset.platform === 'ios';
  private readonly duration = get('duration');
  private readonly audio = get<HTMLAudioElement>('audio');
  private readonly seek = get<HTMLInputElement>('seek');
  private readonly preview = document.createElement('div');
  private options: Readonly<StageSettings> = stageDefaults;
  private active = false;
  private playing = false;
  private idleTimer?: number;

  constructor(
    private readonly api: RendererMusicApi,
    private readonly player: Player,
    private readonly toggleTime: () => void,
    private readonly fail: (message: string) => void,
  ) {
    this.fullscreen.hidden = this.mobile && !document.fullscreenEnabled;
    this.fullscreen.addEventListener('click', () => this.toggleFullscreen());
    if (this.mobile) document.addEventListener('fullscreenchange', () => {
      this.root.dataset.stageFullscreen = String(!!document.fullscreenElement);
      this.labels();
    });
    this.preview.id = 'stage-seek-preview';
    this.preview.hidden = true;
    this.preview.setAttribute('aria-hidden', 'true');
    document.body.append(this.preview);
    this.seek.addEventListener('pointermove', event => this.previewAt(event.clientX));
    this.seek.addEventListener('pointerleave', () => this.hidePreview());
    this.seek.addEventListener('pointercancel', () => this.hidePreview());
    this.seek.addEventListener('pointerup', event => { if (event.pointerType === 'touch') this.hidePreview(); });
    this.seek.addEventListener('blur', () => this.hidePreview());
    this.duration.addEventListener('click', () => { if (this.active) this.toggleTime(); });
    this.duration.addEventListener('keydown', event => {
      if (!this.active || event.repeat || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      this.toggleTime();
    });
    for (const type of ['pointermove', 'pointerdown', 'keydown', 'focusin', 'wheel']) {
      document.addEventListener(type, this.wake, { passive: true, capture: true });
    }
    onLanguageChange(() => this.labels());
    this.labels();
  }

  get isFullscreen(): boolean { return this.root.dataset.stageFullscreen === 'true'; }

  toggleFullscreen(): void {
    const task = this.mobile
      ? (this.isFullscreen ? document.exitFullscreen() : document.documentElement.requestFullscreen())
      : this.api.desktopCommand(this.isFullscreen ? 'exit-fullscreen' : 'fullscreen');
    void task.catch(() => this.fail(t('app.windowFailed')));
  }

  apply(s: Readonly<StageSettings>): void {
    this.options = s;
    if (!this.mobile) {
      // Use the same buttons and listeners in each layout. Cover-only hides the lyric toolbar.
      const anchor = get(s['exclusive-modes'] === 'song-info-only' ? 'now-mini' : 'lyric-layers');
      if (this.fullscreen.nextElementSibling !== anchor) anchor.before(get('now-comments'), this.fullscreen);
    }
    this.root.classList.toggle('refined-controls', s['refined-control-bar']);
    this.root.classList.toggle('pin-progress', s['bottom-progressbar'] && s['refined-control-bar']);
    this.root.classList.toggle('keep-controls', s['always-show-bottombar']);
    this.root.classList.toggle('hide-full-bar', s['hide-entire-bottombar-when-idle']);
    if (!s['enable-progressbar-preview']) this.hidePreview();
    this.labels();
    this.time();
    this.wake();
  }

  setPage(active: boolean): void {
    if (this.active && !active && this.isFullscreen) this.toggleFullscreen();
    this.active = active;
    if (active) {
      this.duration.tabIndex = 0;
      this.duration.setAttribute('role', 'button');
    } else {
      this.duration.removeAttribute('role');
      this.duration.removeAttribute('tabindex');
      this.duration.removeAttribute('aria-pressed');
      this.duration.removeAttribute('title');
      this.duration.removeAttribute('aria-label');
      this.hidePreview();
    }
    this.labels();
    this.time();
    this.wake();
  }

  private labels(): void {
    const zh = getLanguage() === 'zh-CN';
    const full = this.isFullscreen ? (zh ? '退出全屏' : 'Exit full screen') : (zh ? '全屏' : 'Full screen');
    this.fullscreen.setAttribute('aria-label', full);
    this.fullscreen.title = full;
    this.fullscreen.setAttribute('aria-pressed', String(this.isFullscreen));
    if (!this.active) return;
    this.duration.title = this.options.remaining ? (zh ? '显示总时长' : 'Show duration') : (zh ? '显示剩余时间' : 'Show remaining time');
    this.duration.setAttribute('aria-pressed', String(this.options.remaining));
  }

  time(): void {
    if (this.playing !== this.player.isPlaying) {
      this.playing = this.player.isPlaying;
      this.wake();
    }
    const total = Number.isFinite(this.audio.duration) ? this.audio.duration : (this.player.current?.durationMs ?? 0) / 1000;
    const text = this.active && this.options.remaining && total > 0 ?
      '-' + formatTime(Math.max(0, total - this.player.elapsed)) : formatTime(total);
    if (this.duration.textContent !== text) this.duration.textContent = text;
    if (this.active && this.duration.getAttribute('aria-label') !== this.duration.title + ' ' + text) {
      this.duration.setAttribute('aria-label', this.duration.title + ' ' + text);
    }
  }

  private readonly wake = (): void => {
    clearTimeout(this.idleTimer);
    if (this.root.classList.contains('stage-idle')) this.root.classList.remove('stage-idle');
    if (!this.active || !this.playing) return;
    this.idleTimer = window.setTimeout(() => {
      if (document.querySelector('dialog[open], #stage-menu:not([hidden])') ||
          this.player.lyricsPanel.copyMode || !this.preview.hidden) return;
      this.root.classList.add('stage-idle');
    }, 1600);
  };

  hidePreview(): void { this.preview.hidden = true; }

  private previewAt(x: number): void {
    if (!this.active || !this.options['enable-progressbar-preview'] || this.seek.disabled ||
        !this.player.lyricsPanel.hasTimestamps) return this.hidePreview();
    const rect = this.seek.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (x - rect.left - 6) / Math.max(1, rect.width - 12)));
    const seconds = ratio * Number(this.seek.max);
    const line = this.player.lyricsPanel.activeAt(seconds);
    if (!line.text.trim()) return this.hidePreview();
    const text = formatTime(seconds) + '  ·  ' + line.text;
    if (this.preview.textContent !== text) this.preview.textContent = text;
    this.preview.hidden = false;
    const width = this.preview.offsetWidth;
    this.preview.style.left = Math.max(8, Math.min(innerWidth - 8 - width, x - width / 2)) + 'px';
    this.preview.style.bottom = Math.max(8, innerHeight - rect.top + 3) + 'px';
  }
}
