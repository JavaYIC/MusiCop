import type { MusicApi, PlaybackFailureCode, Song, SongSource, StreamResult } from '../shared/contracts.js';
import { errorMessage, formatTime, get, message, setImage } from './dom.js';
import { LyricsPanel } from './lyrics.js';

interface PlaybackBlock {
  song: Song;
  code: PlaybackFailureCode | 'DURATION_MISMATCH';
  message: string;
  loginVersion: number;
}

const sourceNames: Record<SongSource, string> = {
  netease: '网易云音乐',
  demo: '本机样曲',
  plugin: '插件音源',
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
      this.muteButton.title = muted ? '恢复声音' : '静音';
      this.muteButton.setAttribute('aria-label', this.muteButton.title);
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
      this.notify('音源加载失败。可以重试，或选择另一首歌。');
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
    this.notify(`已加入队列 · ${song.title}`);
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
    get('now-title').textContent = song.title;
    get('now-artist').textContent = song.artist;
    get('now-album').textContent = song.album;
    get('player-title').textContent = song.title;
    get('player-artist').textContent = song.artist;
    setImage(get<HTMLImageElement>('now-cover'), song.cover);
    setImage(get<HTMLImageElement>('player-cover'), song.cover);
    this.lyricsPanel.showStatus('正在加载歌词…');
    this.syncTime();
    this.syncControls();
    this.trackChanged();

    void this.api.lyrics(song.source, song.id).then((lyrics) => {
      if (generation === this.generation) {
        this.lyricsPanel.show(lyrics, this.audio.currentTime);
        this.timelineChanged();
      }
    }).catch(() => {
      if (generation === this.generation) this.lyricsPanel.showStatus('歌词加载失败');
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
      if (!result.url) throw new Error('这首歌曲当前没有可用音源。');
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
          message: '已登录，暂时无法获取完整音源。请稍后重试。',
        });
      }
      this.notify(errorMessage(error, '无法获取音源。'));
    }
    if (generation === this.generation) this.syncControls();
  }

  private showPlaybackBlock(block?: PlaybackBlock): void {
    this.playbackBlock = block;
    const loginRequired = block?.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM';
    for (const prefix of ['', 'library-']) {
      get(prefix + 'playback-status').hidden = !block;
      get(prefix + 'playback-status-text').textContent = block?.message ?? '';
      get(prefix + 'playback-login').hidden = !loginRequired;
    }
  }

  private showMedia(source?: SongSource, media?: Extract<StreamResult, { ok: true }>['media']): void {
    get('now-media').hidden = source === undefined;
    const providerName = media?.providerName ?? (source ? sourceNames[source] : '');
    const provider = get('now-source');
    provider.textContent = providerName ? `音源 · ${providerName}` : '';
    provider.title = provider.textContent;
    const attribution = get('now-attribution');
    message(attribution, media?.attribution);
    attribution.title = media?.attribution ?? '';
    const license = get('now-license');
    message(license, media?.licenseUrl ? `许可 · ${media.licenseUrl}` : undefined);
    license.title = media?.licenseUrl ?? '';

    this.downloadToken = media?.downloadToken;
    this.expectedDurationMs = media?.durationMs;
    message(this.downloadStatus);
    this.syncDownloadButton();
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
      this.showPlaybackBlock({ song, code: 'DURATION_MISMATCH', message: '当前音源的实际时长与歌曲信息不符。请重试，或选择另一首歌。', loginVersion: this.loginVersion });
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
    message(this.downloadStatus, '请选择保存位置。');
    try {
      const result = await this.api.download(token);
      if (generation === this.generation) {
        message(this.downloadStatus, result === 'saved' ? '已保存到选择的位置。' : '已取消下载。');
        if (result === 'saved' && document.documentElement.dataset.presentation !== 'now') {
          this.notify(`已下载 · ${song.title}`);
        }
      } else if (result === 'saved') {
        this.notify(`已下载 · ${song.title}`);
      }
    } catch (error) {
      const text = errorMessage(error, '下载失败，请重试。');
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
    button.title = saving ? '保存中…' : '下载歌曲';
    button.setAttribute('aria-label', button.title);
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
        this.notify('无法播放这首歌。可以重试，或选择另一首歌。');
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
    const label = active ? '暂停' : '播放';
    this.playButton.disabled = this.songs.length === 0;
    this.playButton.dataset.playing = String(active);
    this.playButton.textContent = active ? 'Ⅱ' : '▶︎';
    this.playButton.title = label;
    this.playButton.setAttribute('aria-label', label);
    this.previousButton.disabled = this.index < 0;
    this.nextButton.disabled = this.index >= this.songs.length - 1 &&
      (this.mode !== 'shuffle' || this.songs.length < 2);
    const mode = get<HTMLButtonElement>('play-mode');
    const modes = { linear: '顺序播放', shuffle: '随机播放', repeat: '单曲循环' };
    mode.dataset.mode = this.mode;
    mode.title = modes[this.mode];
    mode.setAttribute('aria-label', modes[this.mode]);
  }
}
