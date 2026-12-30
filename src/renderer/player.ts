import { backupPriority, type BackupSource, type LibraryEntry, type MusicApi, type RendererMusicApi, type PlaybackFailureCode, type Song, type SongSource, type StreamMediaInfo } from '../shared/contracts.js';
import { coverFor, errorDetail, errorMessage, formatTime, get, localizedMessage, message, setImage } from './dom.js';
import { clearLocalization, localize, localizeAttribute, onLanguageChange, t, translateApiMessage, type MessageKey } from './i18n.js';
import { LyricsPanel } from './lyrics.js';
import { releaseForTiming, releaseOffsetMs } from '../shared/release-timing.js';
import type { SourceNote } from '../shared/source-diagnostics.js';
import { bindSourceDialog } from './source-dialog.js';
import { demoSongs } from '../shared/demo.js';
import { libraryLimits, queueWindowStart } from '../shared/ui-state.js';
import type { PlaybackItem, PlaybackMode, PlaybackSelection, StreamRetry } from '../shared/contracts.js';

interface QueueEntry extends LibraryEntry, PlaybackItem {}

interface FMSession {
  loading?: Promise<void>;
  advance?: symbol;
  exhausted?: boolean;
}

// Keep a finite listening history even if the radio runs all day.
const fmHistory = 100;

function fmSongs(batch: readonly Song[], previous: readonly QueueEntry[] = []): Song[] {
  const seen = new Set(previous.map(entry => entry.song.id));
  return batch.filter(song => {
    if (song.source !== 'netease' || seen.has(song.id)) return false;
    seen.add(song.id);
    return true;
  });
}

function restoreEntry(item: PlaybackItem): QueueEntry | undefined {
  const song = item.song.source === 'demo' ? demoSongs.find(demo => demo.id === item.song.id) : item.song;
  return song && { song, fromAccount: item.fromAccount, addedAt: 0 };
}

interface PlaybackBlock {
  song: Song;
  code: PlaybackFailureCode;
  diagnostics?: SourceNote[];
  message: string | { key: MessageKey };
}

const sourceNames: Record<SongSource, MessageKey> = {
  podcast: 'podcasts.source',
  local: 'localMusic.title',
  netease: 'player.netease',
  demo: 'player.localSample',
  plugin: 'player.pluginSource',
};

function durationToleranceMs(expectedMs: number): number {
  return Math.max(2_500, expectedMs * 0.02);
}

export class Player {
  private readonly audio = get<HTMLAudioElement>('audio');
  private readonly playButton = get<HTMLButtonElement>('play-toggle');
  private readonly previousButton = get<HTMLButtonElement>('previous-track');
  private readonly nextButton = get<HTMLButtonElement>('next-track');
  private readonly seekInput = get<HTMLInputElement>('seek');
  private readonly playerBar = this.seekInput.closest<HTMLElement>('.player')!;
  private readonly volumeInput = get<HTMLInputElement>('volume');
  private readonly muteButton = get<HTMLButtonElement>('mute');
  private readonly downloadButton = get<HTMLButtonElement>('download-track');
  private readonly downloadStatus = get('download-status');
  readonly lyricsPanel = new LyricsPanel(
    (time) => { this.seek(time); if (this.audio.paused && this.audio.currentSrc) void this.play(); },
    (range) => {
      this.lyricLoop = range;
      if (range) this.cancelPreparation();
    },
  );
  private entries: QueueEntry[] = [];
  private requestedNext?: QueueEntry;
  private fm?: FMSession;
  // Removing the final row empties the queue without blanking the player.
  private standby: QueueEntry = { song: demoSongs[0], fromAccount: false, addedAt: 0 };
  private restoredAt = 0;
  private index = -1;
  private generation = 0;
  private selectedLyrics?: ReturnType<MusicApi['lyrics']>;
  private pendingLyricRelease?: string;
  private lyricPreview?: { entry: QueueEntry; request: ReturnType<MusicApi['lyrics']> };
  private loginVersion = 0;
  private playbackBlock: PlaybackBlock | undefined;
  private currentMedia: { source?: SongSource } & Partial<StreamMediaInfo> = {};
  private readonly attemptedSources = new Set<BackupSource>();
  private resumeAt?: number;
  private downloadToken: string | undefined;
  private downloadGeneration: number | undefined;
  private expectedDurationMs: number | undefined;
  private pending = false;
  private playAttempt = 0;
  private mediaDeadline?: number;
  private lastVolume = 0.75;
  private desiredPlaying = false;
  private lyricLoop?: { start: number; end: number };
  private previousPosition?: number;
  private preparationAttempted = false;
  private preparedNext?: QueueEntry;

  constructor(
    private readonly api: RendererMusicApi,
    private readonly notify: (text: string) => void,
    private readonly queueChanged: () => void,
    private readonly trackChanged: (keepHistory?: boolean) => void,
    private readonly timelineChanged: () => void,
    private mode: PlaybackMode,
    private readonly modeChanged: (mode: PlaybackMode) => void,
    private readonly canRecommend: (song: Song) => boolean = () => true,
  ) {
    this.audio.volume = Number(this.volumeInput.value);
    this.playButton.addEventListener('click', () => this.toggle());
    get('refresh-stream').addEventListener('click', () => {
      if (this.pending || this.downloadGeneration !== undefined) return;
      // Keep the selected queue entry and seek only after the new media passes validation.
      this.restoredAt = this.elapsed;
      this.load(this.current, this.index, this.desiredPlaying || this.isPlaying);
    });
    bindSourceDialog(() => this.playbackBlock?.diagnostics);
    for (const id of ['playback-retry', 'library-playback-retry']) {
      get(id).addEventListener('click', () => {
        if (!this.pending && this.playbackBlock) this.select(this.index);
      });
    }
    this.downloadButton.addEventListener('click', () => { void this.downloadCurrent(); });
    this.previousButton.addEventListener('click', () => {
      if (this.elapsed > 4 || this.index === 0) this.seek(0);
      else this.select(this.index - 1);
    });
    this.nextButton.addEventListener('click', () => this.next());
    get('play-mode').addEventListener('click', () => {
      this.cancelPreparation();
      if (this.fm) {
        this.fm = undefined;
        this.queueChanged();
      } else this.setMode(this.mode === 'linear' ? 'shuffle' : this.mode === 'shuffle' ? 'repeat' : 'linear');
      this.syncControls();
    });
    this.seekInput.addEventListener('input', () => this.seek(Number(this.seekInput.value)));
    this.volumeInput.addEventListener('input', () => {
      this.audio.volume = Number(this.volumeInput.value);
      if (this.audio.volume > 0) this.lastVolume = this.audio.volume;
      this.audio.muted = false;
    });
    this.muteButton.addEventListener('click', () => {
      if (this.audio.volume === 0) {
        this.audio.volume = this.lastVolume;
        this.audio.muted = false;
      } else this.audio.muted = !this.audio.muted;
    });
    this.audio.addEventListener('volumechange', () => {
      this.volumeInput.value = String(this.audio.volume);
      const muted = this.audio.muted || this.audio.volume === 0;
      this.muteButton.setAttribute('aria-pressed', String(muted));
      const label = muted ? 'ui.unmute' : 'ui.mute';
      localizeAttribute(this.muteButton, 'title', label);
      localizeAttribute(this.muteButton, 'aria-label', label);
    });
    for (const event of ['play', 'pause', 'playing']) {
      this.audio.addEventListener(event, () => {
        // A system media key or an iOS interruption can pause without a button click.
        const interrupted = this.canRecoverMedia && (this.audio.error || this.audio.ended);
        if (event === 'pause' && this.audio.paused && !this.audio.ended) this.cancelPreparation();
        if (event === 'pause' && this.audio.paused && !this.pending && !interrupted) {
          if (this.fm && !this.audio.ended) this.fm.advance = undefined;
          this.finishLoading();
          this.desiredPlaying = false;
          this.playAttempt++;
        }
        if (event === 'playing' && !this.audio.paused) {
          this.desiredPlaying = true;
          this.finishLoading();
          if (this.pendingLyricRelease) void this.alignRelease();
        }
        this.syncControls();
        this.timelineChanged();
      });
    }
    for (const event of ['timeupdate', 'loadedmetadata', 'durationchange', 'seeked']) {
      this.audio.addEventListener(event, () => this.syncTime());
    }
    this.audio.addEventListener('seeking', () => this.cancelPreparation());
    this.audio.addEventListener('timeupdate', () => this.prepareFollowingTrack());
    this.audio.addEventListener('loadedmetadata', () => this.validateMedia());
    this.audio.addEventListener('waiting', () => {
      if (!this.audio.paused && !this.audio.seeking && this.audio.getAttribute('src')) this.watchLoading(25_000);
    });
    this.audio.addEventListener('ended', () => {
      if (!this.audio.ended) return;
      const expected = this.expectedDurationMs;
      if (this.canRecoverMedia && expected && expected - this.elapsed * 1000 > durationToleranceMs(expected)) {
        this.failMedia('player.loadFailed');
        return;
      }
      if (this.lyricLoop || this.effectiveMode === 'repeat') {
        this.seek(this.lyricLoop?.start ?? 0);
        void this.play();
      } else if (this.fm || this.index + 1 < this.entries.length || (this.mode === 'shuffle' && this.entries.length > 1)) {
        if (this.fm) this.desiredPlaying = false;
        this.next();
      } else {
        this.desiredPlaying = false;
        this.syncControls();
      }
    });
    this.audio.addEventListener('error', () => {
      if (!this.audio.getAttribute('src') || !this.audio.error) return;
      this.cancelPreparation();
      if (this.canRecoverMedia && this.audio.error.code !== MediaError.MEDIA_ERR_ABORTED) {
        this.failMedia('player.loadFailed');
        return;
      }
      this.finishLoading();
      this.pending = false;
      this.desiredPlaying = false;
      this.syncDownloadButton();
      this.syncControls();
      this.blockPlayback({ key: 'player.loadFailed' });
    });
    this.syncControls();
    onLanguageChange(() => {
      this.showPlaybackBlock(this.playbackBlock);
      this.renderMediaSource();
    });
  }

  private prepareFollowingTrack(): void {
    if (this.preparationAttempted || this.effectiveMode !== 'linear' || this.lyricLoop || this.pending ||
        !this.desiredPlaying || !this.isPlaying || this.audio.seeking || this.audio.error) return;
    // Require consecutive playback samples across the threshold. A seek into
    // the final seconds or a late metadata event alone must never trigger I/O.
    const previous = this.previousPosition;
    const current = this.previousPosition = this.audio.currentTime;
    const threshold = this.audio.duration - 10;
    if (previous === undefined || !(previous < threshold && current >= threshold) || current - previous > 2) return;
    const next = this.entries[this.index + 1];
    if (next?.song.source !== 'netease') return;
    this.preparationAttempted = true;
    this.preparedNext = next;
    void this.api.prepareNext(next.song.id).catch(() => {});
  }

  private cancelPreparation(): void {
    this.previousPosition = undefined;
    if (!this.preparedNext) return;
    this.preparedNext = undefined;
    void this.api.prepareNext('').catch(() => {});
  }

  private watchLoading(timeout: number): void {
    window.clearTimeout(this.mediaDeadline);
    this.playButton.setAttribute('aria-busy', 'true');
    this.mediaDeadline = window.setTimeout(() => this.failMedia('player.timeout'), timeout);
  }

  private get canRecoverMedia(): boolean {
    return this.currentMedia.source === 'netease';
  }

  private failMedia(key: MessageKey): void {
    const song = this.current;
    if (!this.canRecoverMedia || song?.source !== 'netease') {
      this.stopWithError(key);
      return;
    }

    // The final failure also goes back to the resolver to invalidate a bad
    // mapping and restore the original playback or sign-in prompt.
    const media = this.currentMedia;
    const failed: StreamRetry = media.backupSource ? [...this.attemptedSources]
      : media.publicRelease ? 'public-release' : media.alternate ? 'alternate' : 'official';
    this.resumeAt = this.elapsed;
    this.prepareStream();
    this.syncControls();
    void this.requestStream(song, failed);
  }

  pluginChanged(id: string): void {
    if (this.currentMedia.pluginId === id) this.stopWithError('player.pluginChanged');
  }

  private stopWithError(key: MessageKey): void {
    this.cancelPreparation();
    this.finishLoading();
    this.generation++;
    this.pending = this.desiredPlaying = false;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.showMedia();
    this.syncControls();
    this.blockPlayback({ key });
  }

  private finishLoading(): void {
    window.clearTimeout(this.mediaDeadline);
    this.playButton.removeAttribute('aria-busy');
  }

  get queue(): readonly LibraryEntry[] { return this.entries; }
  private get hasRequest(): boolean {
    return !!this.requestedNext && this.entries[this.index + 1] === this.requestedNext;
  }
  private get effectiveMode(): PlaybackMode { return this.fm || this.hasRequest ? 'linear' : this.mode; }
  get fmTracks(): Song[] | undefined {
    return this.fm ? this.entries.slice(this.index).map(entry => entry.song) : undefined;
  }
  private get selected(): QueueEntry { return this.entries[this.index] ?? this.standby; }
  get current(): Song { return this.selected.song; }
  get followingSong(): Song | undefined {
    return this.effectiveMode === 'linear' && !this.lyricLoop && this.index >= 0
      ? this.entries[this.index + 1]?.song : undefined;
  }
  get currentFromAccount(): boolean { return this.selected.fromAccount; }
  get currentIndex(): number { return this.index; }
  get elapsed(): number {
    if (this.restoredAt) return this.restoredAt;
    return this.resumeAt ?? (this.audio.currentTime || 0);
  }
  get isPlaying(): boolean { return !this.audio.paused && !this.audio.ended && this.audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA; }

  lyricAt(offsetMs = 0) { return this.lyricsPanel.activeAt(this.elapsed - offsetMs / 1000); }

  centerLyrics(): void { this.lyricsPanel.centerActive(); }

  playbackSnapshot(): PlaybackSelection {
    return {
      song: this.current, fromAccount: this.currentFromAccount,
      positionMs: this.audio.ended ? 0 : Math.round(this.elapsed * 1000),
      queue: this.entries.slice(), index: this.index,
      ...(this.fm && { personalFM: true }),
      ...(this.hasRequest && { playNext: true }),
    };
  }

  restoreSelection(saved: PlaybackSelection | undefined, signedIn = false, previewLyrics = false): void {
    const allowed = (item: PlaybackItem) => !item.fromAccount || signedIn;
    const items = saved?.queue ?? (saved ? [saved] : []);
    this.entries = [];
    this.index = -1;
    this.requestedNext = undefined;
    for (const [slot, item] of items.entries()) {
      if (!allowed(item)) continue;
      const entry = restoreEntry(item);
      if (!entry) continue;
      if (slot === (saved?.index ?? 0)) this.index = this.entries.length;
      if (saved?.playNext && !saved.personalFM && this.index >= 0 && slot === (saved.index ?? 0) + 1) {
        this.requestedNext = entry;
      }
      this.entries.push(entry);
    }
    const detached = saved && !items.length && allowed(saved) ? restoreEntry(saved) : undefined;
    if (detached) this.standby = detached;
    this.restoredAt = this.index >= 0 || detached ? (saved?.positionMs ?? 0) / 1000 : 0;
    if (this.index < 0 && this.entries.length) this.index = 0;
    this.fm = signedIn && this.api.homeFM && saved?.personalFM && this.index >= 0 &&
      this.entries.every(entry => entry.fromAccount && entry.song.source === 'netease') ? {} : undefined;
    this.showSelection(true);
    if (previewLyrics && (this.index >= 0 || detached)) this.previewSelection();
  }

  playFrom(songs: readonly Song[], index: number, fromAccount: boolean | ((song: Song) => boolean) = false): void {
    if (!Number.isInteger(index) || !songs[index]) return;
    this.fm = undefined;
    this.startQueue(songs, index, fromAccount);
  }

  playFM(songs: readonly Song[], index: number): void {
    if (!this.api.homeFM || songs[index]?.source !== 'netease') return;
    if (this.fm && this.entries[this.index + index]?.song === songs[index]) {
      // Playing a preview already in the queue preserves the radio history.
      this.select(this.index + index);
      return;
    }
    const batch = fmSongs(songs);
    this.fm = {};
    this.startQueue(batch, batch.findIndex(song => song.id === songs[index].id), true);
  }

  private startQueue(songs: readonly Song[], index: number, fromAccount: boolean | ((song: Song) => boolean)): void {
    this.restoredAt = 0;
    this.requestedNext = undefined;
    const limit = libraryLimits.tracks;
    const start = queueWindowStart(songs.length, index);
    const tracks = songs.length > limit ? songs.slice(start, start + limit) : songs;
    this.entries = tracks.map(song => ({
      song, addedAt: 0, fromAccount: typeof fromAccount === 'function' ? fromAccount(song) : fromAccount,
    }));
    this.select(index - start);
    this.queueChanged();
    if (songs.length > limit) this.notify(t('player.queueWindow', { limit }));
  }

  private setMode(mode: PlaybackMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.modeChanged(mode);
  }

  shuffleFrom(songs: readonly Song[], fromAccount: boolean | ((song: Song) => boolean) = false): void {
    if (!songs.length) return;
    this.setMode('shuffle');
    this.playFrom(songs, Math.floor(Math.random() * songs.length), fromAccount);
  }

  enqueue(song: Song, fromAccount = false): void {
    this.enqueueMany([song], () => fromAccount);
  }

  playNext(song: Song, fromAccount = false): void {
    // Move an upcoming copy, never rewrite the part already heard or transfer
    // an account-only entry to the public part of the queue.
    const match = this.entries.findIndex((entry, i) => i > this.index && entry.fromAccount === fromAccount &&
      entry.song.source === song.source && entry.song.id === song.id);
    if (match < 0 && this.entries.length >= libraryLimits.tracks) {
      this.notify(t('player.queueFull', { limit: libraryLimits.tracks }));
      return;
    }
    this.cancelPreparation();
    this.preparationAttempted = false;
    this.fm = undefined;
    if (this.index < 0) {
      this.entries.push(this.standby);
      this.index = 0;
    }
    if (match >= 0) this.entries.splice(match, 1);
    this.requestedNext = { song, addedAt: 0, fromAccount };
    this.entries.splice(this.index + 1, 0, this.requestedNext);
    this.queueChanged();
    this.syncControls();
    this.notify(t('player.upNext', { title: song.title }));
  }

  enqueueMany(songs: readonly Song[], fromAccount: (song: Song) => boolean): void {
    if (!songs.length) return;
    if (this.entries.length + songs.length > libraryLimits.tracks) {
      this.notify(t(this.entries.length === libraryLimits.tracks ? 'player.queueFull' : 'list.queueLimit',
        { limit: libraryLimits.tracks }));
      return;
    }
    this.cancelPreparation();
    this.fm = undefined;
    for (const song of songs) this.entries.push({ song, addedAt: 0, fromAccount: fromAccount(song) });
    if (this.index < 0) {
      this.restoredAt = 0;
      this.index = 0;
      this.showSelection(false);
    }
    this.queueChanged();
    this.syncControls();
    this.notify(songs.length === 1
      ? t('player.addedToQueue', { title: songs[0].title })
      : t('list.queued', { count: songs.length }));
  }

  signOut(): void {
    this.cancelPreparation();
    this.fm = undefined;
    const current = this.selected;
    if (current.song.source === 'netease') this.showPlaybackBlock();
    const remaining = this.entries.filter(entry => !entry.fromAccount);
    if (remaining.length === this.entries.length && !current.fromAccount) return;
    this.entries = remaining;
    if (this.requestedNext?.fromAccount) this.requestedNext = undefined;
    if (current.fromAccount) {
      // Stop a private track, including any in-flight stream or lyric request.
      // Do not start a different track on sign-out.
      this.standby = { song: demoSongs[0], fromAccount: false, addedAt: 0 };
      this.reset();
    } else {
      this.index = this.entries.indexOf(current);
      this.trackChanged(true);
    }
    this.syncControls();
    this.queueChanged();
  }

  clearQueue(): void {
    if (!this.entries.length) return;
    this.cancelPreparation();
    this.fm = undefined;
    this.standby = this.selected;
    this.entries = [];
    this.reset();
    this.syncControls();
    this.queueChanged();
  }

  removeAt(index: number): void {
    if (!this.entries[index]) return;
    if (this.entries.length === 1) return this.clearQueue();
    this.cancelPreparation();
    if (index === this.index || this.entries[index] === this.requestedNext) this.requestedNext = undefined;
    this.entries.splice(index, 1);
    if (index === this.index) {
      this.restoredAt = 0;
      const next = Math.min(index, this.entries.length - 1);
      this.load(this.entries[next].song, next, this.desiredPlaying || this.isPlaying);
    } else if (index < this.index) {
      this.index--;
      this.trackChanged(true);
    }
    this.syncControls();
    this.queueChanged();
    if (this.desiredPlaying) this.warmFM();
  }

  private reset(): void {
    this.requestedNext = undefined;
    this.restoredAt = 0;
    this.index = this.entries.length ? 0 : -1;
    this.generation++;
    this.attemptedSources.clear();
    this.resumeAt = undefined;
    this.finishLoading();
    this.pending = this.desiredPlaying = false;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.showMedia();
    this.showPlaybackBlock();
    this.showSelection(false);
  }

  private showSelection(restoring: boolean): void {
    this.lyricPreview = undefined;
    this.lyricsPanel.showStatus('ui.lyricsOnPlay');
    this.renderTrack(this.current, restoring);
  }

  // Restore the paused bar without preparing audio. A login refresh, a new
  // selection or starting playback invalidates this preview immediately.
  private previewSelection(): void {
    const entry = this.selected;
    const { song } = entry;
    const request = this.api.lyrics(song.source, song.id);
    const preview = this.lyricPreview = { entry, request };
    void request.then(lyrics => {
      if (this.lyricPreview !== preview || entry !== this.selected) return;
      this.lyricsPanel.show(lyrics, this.elapsed, song);
      this.timelineChanged();
    }).catch(() => {
      if (this.lyricPreview === preview) this.lyricPreview = undefined;
    });
  }

  private renderTrack(song: Song, keepHistory: boolean): void {
    const title = get('now-title');
    const playerTitle = get('player-title');
    clearLocalization(title);
    clearLocalization(playerTitle);
    title.textContent = song.title;
    get('now-artist').textContent = song.artist;
    if (song.source === 'demo') localize(get('now-album'), 'app.demoTracks');
    else {
      clearLocalization(get('now-album'));
      get('now-album').textContent = song.album;
    }
    playerTitle.textContent = song.title;
    playerTitle.title = song.title;
    get('player-artist').textContent = song.artist;
    get('player-artist').title = song.artist;
    setImage(get<HTMLImageElement>('now-cover'), coverFor(song));
    setImage(get<HTMLImageElement>('player-cover'), coverFor(song));
    this.syncTime();
    this.syncControls();
    this.trackChanged(keepHistory);
  }

  select(index: number): void {
    const song = this.entries[index]?.song;
    if (!song) return;
    if (this.index !== index) this.restoredAt = 0;
    this.load(song, index);
  }

  retryAfterLogin(): void {
    this.cancelPreparation();
    this.loginVersion += 1;
    if (!this.pending && this.playbackBlock?.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM') this.select(this.index);
  }

  private prepareStream(): void {
    this.cancelPreparation();
    this.playAttempt++;
    this.pending = true;
    if (this.playbackBlock) this.showPlaybackBlock(this.playbackBlock);
    this.watchLoading(60_000);
    this.showMedia();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
  }

  private load(song: Song, index: number, autoplay = true): void {
    if (this.index !== index) this.requestedNext = undefined;
    const generation = ++this.generation;
    if (this.fm) this.fm.advance = undefined;
    if (this.playbackBlock && (this.playbackBlock.song.id !== song.id || this.playbackBlock.song.source !== song.source)) {
      this.showPlaybackBlock();
    }
    this.index = index;
    this.attemptedSources.clear();
    this.preparationAttempted = false;
    this.resumeAt = undefined;
    this.desiredPlaying = autoplay;
    this.prepareStream();
    // Dispatch the audio request before rendering, queue persistence and lyric IPC.
    void this.requestStream(song);
    if (autoplay) this.warmFM();
    this.lyricsPanel.showStatus('lyrics.loading');
    this.renderTrack(song, false);

    const preview = this.lyricPreview;
    this.lyricPreview = undefined;
    const request = preview?.entry === this.selected ? preview.request : this.api.lyrics(song.source, song.id);
    this.selectedLyrics = request;
    void request.then((lyrics) => {
      if (generation === this.generation) {
        this.lyricsPanel.show(lyrics, this.elapsed, song);
        this.timelineChanged();
      }
    }).catch(() => {
      if (generation === this.generation) this.lyricsPanel.showStatus('lyrics.loadFailed');
    });
  }

  private async requestStream(song: Song, failed?: StreamRetry): Promise<void> {
    const generation = this.generation;
    const loginVersion = this.loginVersion;
    try {
      const needDuration = song.source === 'netease' && !(Number.isFinite(song.durationMs) && song.durationMs > 0);
      const result = await this.api.stream(song.source, song.id, failed, needDuration);
      if (generation !== this.generation) return;
      if (!result.ok) {
        this.finishLoading();
        this.pending = false;
        if (result.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM' && loginVersion !== this.loginVersion) {
          this.select(this.index);
          return;
        }
        this.desiredPlaying = false;
        this.showPlaybackBlock({ song, code: result.code, message: result.message, diagnostics: result.diagnostics });
        this.syncControls();
        return;
      }
      const backup = result.media?.backupSource;
      if (!result.url || (backup && this.attemptedSources.has(backup)) ||
          (needDuration && !(Number.isFinite(result.media?.durationMs) && (result.media?.durationMs ?? 0) > 0))) {
        throw new Error(t('player.noSource'));
      }
      for (const source of result.media?.backupAttempts ?? []) this.attemptedSources.add(source);
      if (backup) this.attemptedSources.add(backup);
      this.showPlaybackBlock();
      this.showMedia(song.source, result.media);
      // Don't spend the full buffering budget on an unresponsive URL.
      // Once metadata arrives, normal playback and rebuffering keep their grace period.
      const canSwitch = this.canRecoverMedia && (!backup ||
        (result.media?.backupRemaining ?? this.attemptedSources.size < backupPriority.length));
      this.watchLoading(canSwitch ? 8_000 : 25_000);
      this.audio.src = result.url;
      if (this.expectedDurationMs === undefined && !this.restoredAt) {
        this.pending = false;
        if (this.desiredPlaying) void this.play();
      }
    } catch (error) {
      if (generation !== this.generation) return;
      this.finishLoading();
      this.pending = false;
      this.desiredPlaying = false;
      this.blockPlayback(errorDetail(error) || { key: 'player.streamFailed' });
    }
    if (generation === this.generation) this.syncControls();
  }

  private blockPlayback(message: PlaybackBlock['message']): void {
    const song = this.current;
    if (song) this.showPlaybackBlock({ song, code: 'FULL_STREAM_UNAVAILABLE', message });
  }

  private showPlaybackBlock(block?: PlaybackBlock): void {
    if (!block && document.activeElement?.closest('.playback-actions')) {
      this.playButton.focus({ preventScroll: true });
    }
    const changed = this.playbackBlock !== block;
    this.playbackBlock = block;
    const retrying = Boolean(block && this.pending);
    const loginRequired = block?.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM';
    for (const prefix of ['', 'library-']) {
      get(prefix + 'playback-status').hidden = !block;
      const status = get(prefix + 'playback-status-text');
      const detail = retrying ? { key: 'player.retrying' as const } : block?.message;
      if (detail && typeof detail !== 'string') localize(status, detail.key);
      else {
        clearLocalization(status);
        status.textContent = detail ? translateApiMessage(detail, t('player.noSource')) : '';
      }
      const login = get<HTMLButtonElement>(prefix + 'playback-login');
      login.hidden = !loginRequired;
      login.disabled = retrying;
      get(prefix + 'playback-diagnose').hidden = retrying || !block?.diagnostics?.length;
      const retry = get<HTMLButtonElement>(prefix + 'playback-retry');
      retry.setAttribute('aria-disabled', String(retrying));
    }
    // The compact layouts have no room for the full status bar.
    if (changed && block && document.documentElement.dataset.windowMode !== 'normal') {
      this.notify(get('library-playback-status-text').textContent || t('player.noSource'));
    }
  }

  // Start after the first playing event. Seeking and rebuffering must not
  // request the second sheet again, and late responses cannot cross streams.
  private async alignRelease(): Promise<void> {
    const id = this.pendingLyricRelease;
    this.pendingLyricRelease = undefined;
    const stream = this.currentMedia;
    if (!id || !this.selectedLyrics || id === this.current.id) return;
    try {
      const { yrc } = await this.selectedLyrics;
      if (!yrc || this.currentMedia !== stream) return;
      const release = await this.api.lyrics('netease', id);
      if (this.currentMedia !== stream) return;
      const offset = releaseOffsetMs(yrc, release.yrc);
      if (!offset) return;
      this.lyricsPanel.setRecordingOffset(offset);
      this.timelineChanged();
    } catch {
      // The selected song's lyrics remain usable if the second sheet is unavailable.
    }
  }

  private showMedia(source?: SongSource, media?: StreamMediaInfo): void {
    this.pendingLyricRelease = releaseForTiming(source, media);
    this.lyricsPanel.setRecordingOffset(0);
    get('now-media').hidden = source === undefined;
    this.currentMedia = { source, ...media };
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
    if ((source === 'netease' || source === 'podcast') && this.current.durationMs > 0) {
      this.expectedDurationMs ??= this.current.durationMs;
    }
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
    if (!this.desiredPlaying || this.audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) this.finishLoading();
    const expected = this.expectedDurationMs;
    if (expected === undefined) {
      if (this.restoredAt) {
        this.pending = false;
        this.startValidatedMedia();
      } else this.syncDownloadButton();
      return;
    }
    const duration = this.audio.duration * 1_000;
    this.pending = false;
    const selected = song.source === 'netease' ? song.durationMs : 0;
    if (!Number.isFinite(duration) || duration <= 0 || Math.abs(duration - expected) > durationToleranceMs(expected) ||
        (selected > 0 && Math.abs(duration - selected) > durationToleranceMs(selected))) {
      this.failMedia('player.durationMismatch');
      return;
    }
    if (this.resumeAt !== undefined) {
      const position = this.resumeAt;
      this.resumeAt = undefined;
      if (position > 0) this.seek(Math.min(position, this.audio.duration - 0.25));
    }
    this.startValidatedMedia();
  }

  private startValidatedMedia(): void {
    // Seek after validation but before play(), so the opening is never heard first.
    if (this.restoredAt) {
      const seconds = this.restoredAt;
      this.restoredAt = 0;
      this.seek(seconds < this.audio.duration ? seconds : 0);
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
    localizedMessage(this.downloadStatus, 'player.saving');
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

  syncDownloadButton(): void {
    const hasMetadata = this.audio.readyState >= HTMLMediaElement.HAVE_METADATA &&
      Number.isFinite(this.audio.duration) && this.audio.duration > 0 && !this.audio.error &&
      this.audio.currentSrc === this.audio.src;
    const unavailable = !this.downloadToken || !hasMetadata;
    const { presentation, platform, windowMode } = document.documentElement.dataset;
    const expanded = presentation === 'now' && platform !== 'ios' && windowMode === 'normal';
    const saving = this.downloadGeneration === this.generation;
    const button = this.downloadButton;
    button.hidden = unavailable && !expanded;
    button.disabled = unavailable || this.downloadGeneration !== undefined;
    const label = saving ? 'player.saving' : unavailable ? 'player.downloadUnavailable' : 'ui.downloadTrack';
    localizeAttribute(button, 'title', label);
    localizeAttribute(button, 'aria-label', label);
    button.dataset.saving = String(saving);
  }

  toggle(): void {
    if (this.fm) this.fm.advance = undefined;
    if (this.pending) {
      this.desiredPlaying = !this.desiredPlaying;
      this.syncControls();
      return;
    }
    if (this.index === -1) {
      this.playFrom([this.current], 0, this.currentFromAccount);
      return;
    }
    if (!this.audio.getAttribute('src') || this.audio.error) {
      this.select(this.index);
      return;
    }
    if (!this.audio.paused || this.desiredPlaying) {
      this.cancelPreparation();
      this.desiredPlaying = false;
      this.audio.pause();
      this.finishLoading();
      this.syncControls();
      return;
    }
    if (this.audio.ended) this.seek(0);
    void this.play();
  }

  private warmFM(): void {
    if (this.fm && !this.fm.exhausted && this.entries.length - this.index <= 3) {
      void this.refillFM(this.fm);
    }
  }

  // Only one batch may be in flight. An old session must never append to a
  // replacement queue, even when the new selection has the very same song ID.
  private refillFM(session: FMSession): Promise<void> {
    if (session.loading) return session.loading;
    session.loading = this.fetchFM(session).finally(() => { session.loading = undefined; });
    return session.loading;
  }

  private async fetchFM(session: FMSession): Promise<void> {
    if (!this.api.homeFM) return;
    let batch: Song[];
    try { batch = await this.api.homeFM(); }
    catch { session.exhausted = true; return; }
    if (this.fm !== session) return;
    const fresh = fmSongs(batch, this.entries).filter(this.canRecommend);
    session.exhausted = !fresh.length;
    if (!fresh.length) return;
    const drop = Math.max(0, this.index - fmHistory);
    this.entries.splice(0, drop);
    this.index -= drop;
    for (const song of fresh) {
      if (this.entries.length >= libraryLimits.tracks) break;
      this.entries.push({ song, addedAt: 0, fromAccount: true });
    }
    this.queueChanged();
    this.syncControls();
  }

  private async advanceFM(session: FMSession): Promise<void> {
    if (session.advance) return;
    const intent = session.advance = Symbol();
    this.syncControls();
    await this.refillFM(session);
    if (session !== this.fm || session.advance !== intent) return;
    session.advance = undefined;
    if (this.entries[this.index + 1]) this.next();
    else {
      this.syncControls();
      this.notify(t('player.fmUnavailable'));
    }
  }

  next(): void {
    if (this.fm && !this.entries[this.index + 1]) {
      void this.advanceFM(this.fm);
    } else if (this.effectiveMode === 'shuffle' && this.entries.length > 1) {
      const next = Math.floor(Math.random() * (this.entries.length - 1));
      this.select(next >= this.index ? next + 1 : next);
    } else {
      const next = this.index + 1;
      // Manual Next and natural handoff may consume only the exact prepared entry.
      // Release the local marker so prepareStream won't cancel the planner's slot.
      if (this.preparedNext === this.entries[next]) this.preparedNext = undefined;
      this.select(next);
    }
  }

  private async play(): Promise<void> {
    this.desiredPlaying = true;
    this.syncControls();
    if (this.pending) return;
    const generation = this.generation;
    const attempt = ++this.playAttempt;
    if (this.audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA || (this.canRecoverMedia && this.audio.paused)) {
      this.watchLoading(25_000);
    }
    try {
      await this.audio.play();
    } catch (error) {
      if (generation !== this.generation || attempt !== this.playAttempt || !this.desiredPlaying) return;
      if (this.canRecoverMedia && !(error instanceof DOMException &&
          (error.name === 'AbortError' || error.name === 'NotAllowedError'))) {
        this.failMedia('player.loadFailed');
        return;
      }
      this.finishLoading();
      this.desiredPlaying = false;
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        this.notify(t('player.playFailed'));
      }
      this.syncControls();
    }
  }

  private seek(time: number): void {
    if (this.fm?.advance) {
      this.fm.advance = undefined;
      this.syncControls();
    }
    const duration = this.audio.duration;
    if (!this.audio.getAttribute('src') && this.restoredAt && Number.isFinite(time)) {
      this.restoredAt = Math.max(0, time);
      this.syncTime();
      this.trackChanged();
      return;
    }
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(time)) return;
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
    if (this.seekInput.disabled === hasDuration) this.seekInput.disabled = !hasDuration;
    const max = String(duration || 1);
    if (this.seekInput.max !== max) this.seekInput.max = max;
    this.seekInput.value = String(elapsed);
    // The slider, floating gradient and palette preview share one progress value.
    const fill = duration ? Math.min(100, Math.max(0, elapsed / duration * 100)) : 0;
    this.playerBar.style.setProperty('--fill', fill + '%');
    const current = formatTime(elapsed);
    const total = formatTime(duration);
    if (get('current-time').textContent !== current) get('current-time').textContent = current;
    if (get('duration').textContent !== total) get('duration').textContent = total;
    const progress = current + ' / ' + total;
    if (this.seekInput.getAttribute('aria-valuetext') !== progress) this.seekInput.setAttribute('aria-valuetext', progress);
    this.lyricsPanel.sync(elapsed);
    this.timelineChanged();
  }

  private syncControls(): void {
    const active = this.desiredPlaying || (!this.audio.paused && !this.audio.ended);
    const label = active ? 'ui.pause' : 'ui.play';
    this.playButton.disabled = false;
    this.playButton.dataset.playing = String(active);
    localizeAttribute(this.playButton, 'title', label);
    localizeAttribute(this.playButton, 'aria-label', label);
    this.previousButton.disabled = this.index < 0;
    this.nextButton.setAttribute('aria-busy', String(!!this.fm?.advance));
    this.nextButton.disabled = !this.fm && this.index >= this.entries.length - 1 &&
      (this.mode !== 'shuffle' || this.entries.length < 2);
    const mode = get<HTMLButtonElement>('play-mode');
    const modes = { linear: 'player.sequential', shuffle: 'ui.shuffle', repeat: 'player.repeatOne', fm: 'player.personalFM' } as const;
    const current = this.fm ? 'fm' : this.mode;
    mode.dataset.mode = current;
    localizeAttribute(mode, 'title', modes[current]);
    localizeAttribute(mode, 'aria-label', modes[current]);
  }
}
