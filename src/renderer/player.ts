import type { MusicApi, PlaybackFailureCode, Song, SongSource, StreamResult } from '../shared/contracts.js';
import { errorMessage, formatTime, get, localizedMessage, message, setImage } from './dom.js';
import { clearLocalization, localize, localizeAttribute, onLanguageChange, t, translateApiMessage, type MessageKey } from './i18n.js';
import { LyricsPanel } from './lyrics.js';

interface PlaybackBlock {
  song: Song;
  code: PlaybackFailureCode | 'DURATION_MISMATCH';
  message: string | { key: MessageKey };
  loginVersion: number;
}

const sourceNames: Record<SongSource, MessageKey> = {
  netease: 'player.netease',
  demo: 'player.localSample',
  plugin: 'player.pluginSource',
};

export class Player {
  private readonly audio = get<HTMLAudioElement>('audio');
  private readonly playButton = get<HTMLButtonElement>('play-toggle');
  private readonly previousButton = get<HTMLButtonElement>('previous-track');
  private readonly nextButton = get<HTMLButtonElement>('next-track');
  private readonly seekInput = get<HTMLInputElement>('seek');
  private readonly volumeInput = get<HTMLInputElement>('volume');
  private readonly muteButton = get<HTMLButtonElement>('mute');
  private readonly downloadButton = get<HTMLButtonElement>('download-track');
  private readonly downloadStatus = get('download-status');
  private readonly lyricsPanel = new LyricsPanel(
    (time) => { this.seek(time); if (this.audio.paused && this.audio.currentSrc) void this.play(); },
    (range) => { this.lyricLoop = range; },
  );
  private songs: Song[] = [];
  private index = -1;
  private generation = 0;
  private loginVersion = 0;
  private playbackBlock: PlaybackBlock | undefined;
  private currentMedia: { source?: SongSource; providerName?: string } = {};
  private downloadToken: string | undefined;
  private downloadGeneration: number | undefined;
  private expectedDurationMs: number | undefined;
  private pending = false;
  private desiredPlaying = false;
  private mode: 'linear' | 'shuffle' | 'repeat' = 'linear';
  private lyricLoop?: { start: number; end: number };

  constructor(
    private readonly api: MusicApi,
    private readonly notify: (text: string) => void,
    private readonly queueChanged: () => void,
    private readonly trackChanged: () => void,
    private readonly timelineChanged: () => void,
  ) {
    this.audio.volume = Number(this.volumeInput.value);
    this.playButton.addEventListener('click', () => this.toggle());
    this.downloadButton.addEventListener('click', () => { void this.downloadCurrent(); });
    this.previousButton.addEventListener('click', () => {
      if (this.audio.currentTime > 4 || this.index === 0) this.seek(0);
      else this.select(this.index - 1);
    });
    this.nextButton.addEventListener('click', () => this.next());
    get('play-mode').addEventListener('click', () => {
      this.mode = this.mode === 'linear' ? 'shuffle' : this.mode === 'shuffle' ? 'repeat' : 'linear';
      this.syncControls();
    });
    this.seekInput.addEventListener('input', () => this.seek(Number(this.seekInput.value)));
    this.volumeInput.addEventListener('input', () => {
      this.audio.volume = Number(this.volumeInput.value);
      this.audio.muted = false;
    });
    this.muteButton.addEventListener('click', () => { this.audio.muted = !this.audio.muted; });
    this.audio.addEventListener('volumechange', () => {
      const muted = this.audio.muted || this.audio.volume === 0;
      this.muteButton.setAttribute('aria-pressed', String(muted));
      this.muteButton.textContent = muted ? '◖×' : '◖))';
      const label = muted ? 'ui.unmute' : 'ui.mute';
      localizeAttribute(this.muteButton, 'title', label);
      localizeAttribute(this.muteButton, 'aria-label', label);
    });
    for (const event of ['play', 'pause', 'playing']) {
      this.audio.addEventListener(event, () => { this.syncControls(); this.timelineChanged(); });
    }
    for (const event of ['timeupdate', 'loadedmetadata', 'durationchange', 'seeked']) {
      this.audio.addEventListener(event, () => this.syncTime());
    }
    this.audio.addEventListener('loadedmetadata', () => this.validateMedia());
    this.audio.addEventListener('ended', () => {
      if (this.lyricLoop || this.mode === 'repeat') {
        this.seek(this.lyricLoop?.start ?? 0);
        void this.play();
      } else if (this.index + 1 < this.songs.length || (this.mode === 'shuffle' && this.songs.length > 1)) this.next();
      else {
        this.desiredPlaying = false;
        this.syncControls();
      }
    });
    this.audio.addEventListener('error', () => {
      if (!this.audio.getAttribute('src')) return;
      this.pending = false;
      this.desiredPlaying = false;
      this.syncDownloadButton();
      this.syncControls();
      this.notify(t('player.loadFailed'));
    });
    onLanguageChange(() => {
      this.showPlaybackBlock(this.playbackBlock);
      this.renderMediaSource();
    });
  }

  get queue(): readonly Song[] { return this.songs; }
  get current(): Song | undefined { return this.songs[this.index]; }
  get currentIndex(): number { return this.index; }
  get elapsed(): number { return this.audio.currentTime || 0; }
  get isPlaying(): boolean { return !this.audio.paused && !this.audio.ended && this.audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA; }

  lyricAt(offsetMs = 0) { return this.lyricsPanel.activeAt(this.elapsed - offsetMs / 1000); }

  centerLyrics(): void { this.lyricsPanel.centerActive(); }

  playFrom(songs: readonly Song[], index: number): void {
    if (!songs[index]) return;
    this.songs = [...songs];
    this.select(index);
    this.queueChanged();
  }

  shuffleFrom(songs: readonly Song[]): void {
    if (!songs.length) return;
    this.mode = 'shuffle';
    this.playFrom(songs, Math.floor(Math.random() * songs.length));
  }

  enqueue(song: Song): void {
    this.songs.push(song);
    this.queueChanged();
    this.syncControls();
    this.notify(t('player.addedToQueue', { title: song.title }));
  }

  select(index: number): void {
    const song = this.songs[index];
    if (!song) return;
    void this.load(song, index);
  }

  retryAfterLogin(): void {
    this.loginVersion += 1;
    if (!this.pending && this.playbackBlock?.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM') this.select(this.index);
  }

  private async load(song: Song, index: number): Promise<void> {
    const generation = ++this.generation;
    const loginVersion = this.loginVersion;
    if (this.playbackBlock && (this.playbackBlock.song.id !== song.id || this.playbackBlock.song.source !== song.source)) {
      this.showPlaybackBlock();
    }
    this.index = index;
    this.pending = true;
    this.desiredPlaying = true;
    this.showMedia();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    const title = get('now-title');
    const playerTitle = get('player-title');
    clearLocalization(title);
    clearLocalization(playerTitle);
    title.textContent = song.title;
    get('now-artist').textContent = song.artist;
    get('now-album').textContent = song.album;
    playerTitle.textContent = song.title;
    get('player-artist').textContent = song.artist;
    setImage(get<HTMLImageElement>('now-cover'), song.cover);
    setImage(get<HTMLImageElement>('player-cover'), song.cover);
    this.lyricsPanel.showStatus('lyrics.loading');
    this.syncTime();
    this.syncControls();
    this.trackChanged();

    void this.api.lyrics(song.source, song.id).then((lyrics) => {
      if (generation === this.generation) {
        this.lyricsPanel.show(lyrics, this.audio.currentTime);
        this.timelineChanged();
      }
    }).catch(() => {
      if (generation === this.generation) this.lyricsPanel.showStatus('lyrics.loadFailed');
    });

    try {
      const result = await this.api.stream(song.source, song.id);
      if (generation !== this.generation) return;
      if (!result.ok) {
        this.pending = false;
        if (result.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM' && loginVersion !== this.loginVersion) {
          this.select(index);
          return;
        }
        this.desiredPlaying = false;
        this.showPlaybackBlock({ song, code: result.code, message: result.message, loginVersion });
        this.syncControls();
        return;
      }
      if (!result.url) throw new Error(t('player.noSource'));
      this.showPlaybackBlock();
      this.showMedia(song.source, result.media);
      this.audio.src = result.url;
      if (this.expectedDurationMs === undefined) {
        this.pending = false;
        if (this.desiredPlaying) void this.play();
      }
    } catch (error) {
      if (generation !== this.generation) return;
      this.pending = false;
      this.desiredPlaying = false;
      if (this.playbackBlock?.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM' && this.playbackBlock.loginVersion !== this.loginVersion) {
        this.showPlaybackBlock({
          ...this.playbackBlock, code: 'FULL_STREAM_UNAVAILABLE',
          message: { key: 'player.signedInNoSource' },
        });
      }
      this.notify(errorMessage(error, t('player.streamFailed')));
    }
    if (generation === this.generation) this.syncControls();
  }

  private showPlaybackBlock(block?: PlaybackBlock): void {
    this.playbackBlock = block;
    const loginRequired = block?.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM';
    for (const prefix of ['', 'library-']) {
      get(prefix + 'playback-status').hidden = !block;
      const status = get(prefix + 'playback-status-text');
      const detail = block?.message;
      if (detail && typeof detail !== 'string') localize(status, detail.key);
      else {
        clearLocalization(status);
        status.textContent = detail ? translateApiMessage(detail, t('player.noSource')) : '';
      }
      get(prefix + 'playback-login').hidden = !loginRequired;
    }
  }

  private showMedia(source?: SongSource, media?: Extract<StreamResult, { ok: true }>['media']): void {
    get('now-media').hidden = source === undefined;
    this.currentMedia = { source, providerName: media?.providerName };
    this.renderMediaSource();
    const attribution = get('now-attribution');
    message(attribution, media?.attribution);
    attribution.title = media?.attribution ?? '';
    const license = get('now-license');
    if (media?.licenseUrl) localizedMessage(license, 'player.license', { url: media.licenseUrl });
    else message(license);
    license.title = media?.licenseUrl ?? '';

    this.downloadToken = media?.downloadToken;
    this.expectedDurationMs = media?.durationMs;
    message(this.downloadStatus);
    this.syncDownloadButton();
  }

  private renderMediaSource(): void {
    const { source, providerName } = this.currentMedia;
    const name = providerName ? translateApiMessage(providerName, providerName) : (source ? t(sourceNames[source]) : '');
    const provider = get('now-source');
    provider.textContent = name ? t('player.source', { name }) : '';
    provider.title = provider.textContent;
  }

  private validateMedia(): void {
    const song = this.current;
    if (!song || !this.audio.currentSrc || this.audio.currentSrc !== this.audio.src) return;
    const expected = this.expectedDurationMs;
    if (expected === undefined) {
      this.syncDownloadButton();
      return;
    }
    const duration = this.audio.duration * 1_000;
    const tolerance = Math.max(2_500, expected * 0.02);
    this.pending = false;
    if (!Number.isFinite(duration) || duration <= 0 || Math.abs(duration - expected) > tolerance) {
      this.desiredPlaying = false;
      this.audio.removeAttribute('src');
      this.audio.load();
      this.showMedia();
      this.showPlaybackBlock({ song, code: 'DURATION_MISMATCH', message: { key: 'player.durationMismatch' }, loginVersion: this.loginVersion });
      this.syncControls();
      return;
    }
    this.syncDownloadButton();
    if (this.desiredPlaying) void this.play();
    else this.syncControls();
  }

  async downloadCurrent(): Promise<void> {
    const song = this.current;
    const token = this.downloadToken;
    if (!song || !token || this.downloadGeneration !== undefined) return;
    const generation = this.generation;
    this.downloadGeneration = generation;
    this.syncDownloadButton();
    localizedMessage(this.downloadStatus, 'player.chooseSaveLocation');
    try {
      const result = await this.api.download(token);
      if (generation === this.generation) {
        localizedMessage(this.downloadStatus, result === 'saved' ? 'player.saved' : 'player.downloadCancelled');
        if (result === 'saved' && document.documentElement.dataset.presentation !== 'now') {
          this.notify(t('player.downloaded', { title: song.title }));
        }
      } else if (result === 'saved') {
        this.notify(t('player.downloaded', { title: song.title }));
      }
    } catch (error) {
      const text = errorMessage(error, t('player.downloadFailed'));
      if (generation === this.generation && document.documentElement.dataset.presentation === 'now') {
        message(this.downloadStatus, text, true);
      }
      else this.notify(`${song.title} · ${text}`);
    } finally {
      this.downloadGeneration = undefined;
      this.syncDownloadButton();
    }
  }

  private syncDownloadButton(): void {
    const hasMetadata = this.audio.readyState >= HTMLMediaElement.HAVE_METADATA &&
      Number.isFinite(this.audio.duration) && this.audio.duration > 0 && !this.audio.error &&
      this.audio.currentSrc === this.audio.src;
    const hidden = !this.downloadToken || !hasMetadata;
    const saving = this.downloadGeneration === this.generation;
    const button = this.downloadButton;
    button.hidden = hidden;
    button.disabled = this.downloadGeneration !== undefined;
    const label = saving ? 'player.saving' : 'ui.downloadTrack';
    localizeAttribute(button, 'title', label);
    localizeAttribute(button, 'aria-label', label);
    button.dataset.saving = String(saving);
  }

  toggle(): void {
    if (this.pending) {
      this.desiredPlaying = !this.desiredPlaying;
      this.syncControls();
      return;
    }
    if (this.index === -1) {
      this.select(0);
      return;
    }
    if (!this.audio.getAttribute('src') || this.audio.error) {
      this.select(this.index);
      return;
    }
    if (!this.audio.paused || this.desiredPlaying) {
      this.desiredPlaying = false;
      this.audio.pause();
      this.syncControls();
      return;
    }
    if (this.audio.ended) this.seek(0);
    void this.play();
  }

  private next(): void {
    if (this.mode === 'shuffle' && this.songs.length > 1) {
      const next = Math.floor(Math.random() * (this.songs.length - 1));
      this.select(next >= this.index ? next + 1 : next);
    } else this.select(this.index + 1);
  }

  private async play(): Promise<void> {
    const generation = this.generation;
    this.desiredPlaying = true;
    this.syncControls();
    try {
      await this.audio.play();
    } catch (error) {
      if (generation !== this.generation || !this.desiredPlaying) return;
      this.desiredPlaying = false;
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        this.notify(t('player.playFailed'));
      }
      this.syncControls();
    }
  }

  private seek(time: number): void {
    const duration = this.audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    this.audio.currentTime = Math.min(duration, Math.max(0, time));
    this.syncTime();
  }

  private syncTime(): void {
    const hasDuration = Number.isFinite(this.audio.duration) && this.audio.duration > 0;
    const duration = hasDuration ? this.audio.duration : (this.current?.durationMs ?? 0) / 1000;
    if (this.lyricLoop && !this.audio.seeking && this.audio.currentTime >= this.lyricLoop.end) {
      this.audio.currentTime = this.lyricLoop.start;
    }
    const elapsed = this.elapsed;
    this.seekInput.disabled = !hasDuration;
    this.seekInput.max = String(duration || 1);
    this.seekInput.value = String(elapsed);
    this.seekInput.style.setProperty('--fill', (duration ? Math.min(100, elapsed / duration * 100) : 0) + '%');
    get('current-time').textContent = formatTime(elapsed);
    get('duration').textContent = formatTime(duration);
    this.lyricsPanel.sync(elapsed);
    this.timelineChanged();
  }

  private syncControls(): void {
    const active = this.desiredPlaying || (!this.audio.paused && !this.audio.ended);
    const label = active ? 'ui.pause' : 'ui.play';
    this.playButton.disabled = this.songs.length === 0;
    this.playButton.dataset.playing = String(active);
    this.playButton.textContent = active ? 'Ⅱ' : '▶︎';
    localizeAttribute(this.playButton, 'title', label);
    localizeAttribute(this.playButton, 'aria-label', label);
    this.previousButton.disabled = this.index < 0;
    this.nextButton.disabled = this.index >= this.songs.length - 1 &&
      (this.mode !== 'shuffle' || this.songs.length < 2);
    const mode = get<HTMLButtonElement>('play-mode');
    const modes = { linear: 'player.sequential', shuffle: 'ui.shuffle', repeat: 'player.repeatOne' } as const;
    mode.dataset.mode = this.mode;
    localizeAttribute(mode, 'title', modes[this.mode]);
    localizeAttribute(mode, 'aria-label', modes[this.mode]);
  }
}
