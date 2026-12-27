import { createApp, h, shallowRef } from 'vue';
import type { RendererMusicApi, Song, UiAppearance } from '../../shared/contracts.js';
import { stageLink, type StageLink } from '../../shared/now-playing.js';
import { fontStack, stageDefaults, stagePatch, stageSettings, type StageKey, type StageValue } from '../../shared/refined.js';
import type { AppearanceController } from '../appearance.js';
import type { Player } from '../player.js';
import { getLanguage, onLanguageChange } from '../i18n.js';
import StagePanel from './StagePanel.vue';
import { coverFor, get, setImage } from '../dom.js';
import { Backdrop } from './backdrop.js';
import { StageControls } from './controls.js';
import { SongComments } from './comments.js';
import { StageMenu } from './stage-menu.js';
import './scene.css';
import './compact-cover.css';

export class NowPage {
  private readonly root = document.documentElement;
  private readonly panel = shallowRef<InstanceType<typeof StagePanel>>();
  private readonly options = shallowRef(stageDefaults);
  private readonly language = shallowRef(getLanguage());
  private presenting = false;
  private active = false;
  private readonly backdrop = new Backdrop();
  private readonly controls: StageControls;
  private readonly menu: StageMenu;
  private readonly comments: SongComments;
  private song?: Song;
  private failedCover?: string;

  constructor(
    private readonly appearances: AppearanceController,
    private readonly player: Player,
    private readonly api: RendererMusicApi,
    private readonly notify: (message: string) => void,
  ) {
    this.controls = new StageControls(api, player, () => this.change('remaining', !this.options.value.remaining), notify);
    this.comments = new SongComments(api);
    this.menu = new StageMenu(player, notify, url => this.openLink('cover', url));
    const host = document.createElement('div');
    host.id = 'refined-player';
    document.body.append(host);
    createApp({ render: () => h(StagePanel, {
      ref: this.panel, settings: this.options.value, appearance: this.appearances.current,
      zh: this.language.value === 'zh-CN', mobile: this.root.dataset.platform === 'ios',
      onChange: (key: StageKey, value: StageValue) => this.change(key, value),
      onUpdate: (patch: Partial<UiAppearance>) => this.appearances.update(patch),
      onOpen: (kind: StageLink) => this.openLink(kind),
      onVisibility: (open: boolean) => this.root.toggleAttribute('data-settings-open', open),
    }) }).mount(host);
    onLanguageChange(next => { this.language.value = next; });
    this.player.lyricsPanel.onLayer = (key, value) => this.change(key, value);
    this.apply();
  }

  private openLink(kind: StageLink, cover?: string): void {
    void this.api.openStageLink(kind, cover).catch(() =>
      this.notify(this.language.value === 'zh-CN' ? '无法打开链接' : 'Could not open link'));
  }

  private change(key: StageKey, value: StageValue): void {
    if (key === 'presentation-mode') {
      this.presenting = value === true;
      this.apply();
      return;
    }
    this.appearances.update(stagePatch(this.appearances.current, key, value));
  }

  apply(): void {
    const s = stageSettings(this.appearances.current);
    const saved = this.appearances.current.refined;
    if (this.root.dataset.platform !== 'ios') {
      s['bottom-progressbar'] = saved?.['bottom-progressbar'] ?? true;
      s.remaining = saved?.remaining ?? false;
    }
    s['presentation-mode'] = this.presenting;
    this.options.value = s;
    this.root.dataset.stagePartial = String(s['partial-bg'] && s['background-type'] !== 'none');
    this.root.dataset.presenting = String(this.presenting);
    this.root.dataset.stageHorizontal = s['horizontal-align'];
    this.root.dataset.stageVertical = s['vertical-align'];
    this.root.classList.toggle('round-cover', !s['rectangle-cover']);
    this.root.classList.toggle('cover-diffusion', s['cover-blurry-shadow']);
    this.root.classList.toggle('stage-glow', s['text-glow']);
    this.root.classList.toggle('auto-mini-info', s['auto-hide-mini-song-info']);
    this.backdrop.apply(s);
    this.controls.apply(s);
    this.updateArtwork();
    if (s['custom-font'] && s['font-family']) this.root.style.setProperty('--rnp-font', fontStack(s['font-family']));
    else this.root.style.removeProperty('--rnp-font');
    const scroll = get('lyrics-scroll');
    scroll.classList.toggle('fit-study-lines', saved?.['lyric-font-size'] === undefined);
    scroll.classList.toggle('fit-study-translations', saved?.['lyric-translation-size-em'] === undefined);
    this.player.lyricsPanel.configureStage(s);
  }

  setPage(open: boolean): void {
    this.active = open;
    this.player.syncDownloadButton();
    this.controls.setPage(open);
    if (!open) {
      this.menu.close();
      this.panel.value?.close(false);
      this.player.lyricsPanel.setCopyMode(false);
      if (this.presenting) this.change('presentation-mode', false);
    }
    this.updateArtwork();
    this.timeline();
    if (open) requestAnimationFrame(() => this.player.lyricsPanel.centerActive(false));
  }

  onTrack(song?: Song): void {
    if (song !== this.song) this.failedCover = undefined;
    this.song = song;
    this.menu.close();
    this.controls.hidePreview();
    const title = song?.title.trim() ?? '';
    const album = get('now-album');
    album.toggleAttribute('data-repeats-title', !!title && title === album.textContent?.trim());
    get('now-alias').textContent = song?.alias?.trim() ?? '';
    for (const id of ['now-title', 'now-alias', 'now-artist', 'now-album']) {
      const line = get(id);
      line.title = line.textContent ?? '';
    }
    get('stage-mini-title').textContent = song?.title ?? '';
    get('stage-mini-artist').textContent = song?.artist ?? '';
    this.updateArtwork();
  }

  timeline(): void {
    this.backdrop.update(this.active, this.player.isPlaying);
    this.controls.time();
  }

  escape(): boolean {
    if (!this.active) return false;
    if (this.player.lyricsPanel.copyMode) this.player.lyricsPanel.setCopyMode(false);
    else if (this.presenting) this.change('presentation-mode', false);
    else if (this.controls.isFullscreen) this.controls.toggleFullscreen();
    else return false;
    return true;
  }

  private updateArtwork(): void {
    const s = this.options.value;
    this.comments.setTrack(this.song, !this.active || s['hide-comments']);
    const alias = this.song?.alias?.trim();
    get('now-alias').hidden = !this.active || !alias || alias === this.song?.title.trim() || s['hide-song-alias-name'];
    const mini = this.active && s['exclusive-modes'] === 'lyric-only' && !!this.song;
    get('stage-mini-info').hidden = !mini;
    const original = coverFor(this.song);
    const publicArt = this.song?.source === 'netease' && stageLink('cover', original);
    const size = s['album-size'];
    const variant = publicArt && this.active ? publicArt + '?param=' + size + 'y' + size : undefined;
    const desired = variant && variant !== this.failedCover ? variant : original;
    const image = get<HTMLImageElement>('now-cover');
    if (desired && image.getAttribute('src') !== desired) {
      setImage(image, desired);
      if (desired !== original) image.onerror = () => {
        if (image.getAttribute('src') !== desired) return;
        this.failedCover = desired;
        setImage(image, original);
        if (get('stage-mini-info').hidden) return;
        setImage(get<HTMLImageElement>('stage-mini-cover'), original);
      };
    }
    const thumbnail = get<HTMLImageElement>('stage-mini-cover');
    if (mini && thumbnail.getAttribute('src') !== (desired ?? null)) setImage(thumbnail, desired);
  }
}
