import type { GenerationApi } from './lyric-generation.js';
import type { PodcastDownloads, DownloadUpdate } from './podcast-downloads.js';

export type SongSource = 'netease' | 'demo' | 'plugin' | 'local' | 'podcast';
export type PlaylistSource = 'netease' | 'demo';
export const playlistPreviewSize = 5;

export interface Song {
  id: string;
  source: SongSource;
  title: string;
  alias?: string;
  artist: string;
  /** Display hints from the catalogue. Never used to authorize media. */
  artistId?: string;
  /** A podcast recording can be listed in the library after its catalogue page closes. */
  radioId?: string;
  programId?: string;
  catalogueQuality?: 'HQ' | 'SQ' | 'Hi-Res';
  album: string;
  isrc?: string;
  cover?: string;
  durationMs: number;
}

/** A date belongs to one occurrence in a playlist, never to the recording. */
export interface PlaylistTrack extends Song {
  playlistAddedAt?: number;
}

export interface Playlist {
  id: string;
  source: PlaylistSource;
  name: string;
  cover?: string;
  creator?: string;
  trackCount: number;
  playCount?: number;
}

export interface Account {
  id: string;
  name: string;
  avatar?: string;
}

export interface LyricCredit { role: string; name: string }
export interface SongComment { author: string; body: string; likes: number }

export interface Lyrics {
  credits?: LyricCredit[];
  primary: string;
  translated: string;
  pronunciation?: string;
  yrc?: string;
  generatedYrc?: string;
}

export type DesktopCommand = 'minimize' | 'maximize' | 'close' | 'normal' | 'classic' |
  'strip' | 'cover' | 'wide' | 'lyrics' | 'fullscreen' | 'exit-fullscreen' |
  'cover-move' | 'cover-resize' | 'cover-drag' | 'cover-release';
export type DesktopOffsetChange = -100 | 100 | 'reset';
export type Language = 'zh-CN' | 'en';

export interface DesktopWindowState {
  trayAvailable?: boolean;
  maximized: boolean;
  fullscreen?: boolean;
  miniPixels?: { width: number; height: number };
  lyricsVisible: boolean;
  mode: 'normal' | 'classic' | 'strip' | 'cover' | 'wide';
}

export interface DesktopLyricsState {
  timing?: { words: import('./timed-lyrics.js').TimedWord[]; seconds: number; playing: boolean };
  language?: Language;
  title: string;
  line: string;
  translation: string;
  offsetMs: number;
  theme: 'light' | 'dark';
  accent: string;
}

export interface LyricPreferences {
  timedLyrics: boolean;
  wordLyrics: boolean;
  studyMode: boolean;
  studyReadings: boolean;
  studyGlosses: boolean;
  automaticLyrics: boolean;
}

export interface UiAppearance extends Partial<LyricPreferences> {
  skin?: 'default' | 'material';
  material?: import('./material.js').MaterialPreferences;
  refined?: import('./refined.js').StagePreferences;
  language?: Language;
  theme: 'system' | 'light' | 'dark';
  playerTheme: 'app' | 'system' | 'light' | 'dark';
  accent: string;
  coverTone: 'off' | 'soft' | 'vivid' | 'tinted';
  playerDisplay: 'both' | 'lyrics' | 'cover';
  lyricShadow: boolean;
  inlineLyrics: boolean;
  lyricBar?: import('./lyric-bar.js').BarSettings;
  desktopOffsetMs: number;
  miniStyle: 'classic' | 'adaptive';
  miniVariant: 'strip' | 'cover' | 'wide';
  hiddenNav: string[];
}

export interface LibraryEntry {
  song: Song;
  addedAt: number;
}

export interface LocalPlaylist {
  id: string;
  name: string;
  entries: LibraryEntry[];
}

export interface PlaybackItem {
  song: Song;
  fromAccount: boolean;
}

export interface PlaybackSelection extends PlaybackItem {
  positionMs?: number;
  queue?: PlaybackItem[];
  index?: number;
  /** An account FM queue overrides the ordinary playback mode until exited. */
  personalFM?: true;
  /** The exact adjacent entry takes precedence over shuffle or repeat once. */
  playNext?: true;
}

export type PlaybackMode = 'linear' | 'shuffle' | 'repeat';

export interface UserLibrary {
  playbackMode: PlaybackMode;
  /** Metadata only. Opening the app must not resolve a stream or play audio. */
  lastSelection?: PlaybackSelection;
  liked: LibraryEntry[];
  /** Previously shared track IDs, scoped to each account. Never a list of pending writes. */
  favoriteSync?: Record<string, string[]>;
  /** Explicit local recommendation exclusions. Never sent to the provider. */
  hiddenRecommendations?: string[];
  recent: LibraryEntry[];
  lists: LocalPlaylist[];
  pinned: Playlist[];
  searchHistory: string[];
}

export type FavoriteMode = 'local' | 'cloud' | 'both';

export interface UiState {
  appearance: UiAppearance;
  library: UserLibrary;
  /** Device-local choices keyed by NetEase user ID. The guest can only choose local. */
  favoriteModes?: Record<string, FavoriteMode>;
  /** Single-destination accounts that also display the other library. Never grants write access. */
  favoriteMerge?: string[];
  /** Startup hint only, never written to disk. */
  newProfile?: true;
  /** Desktop opt-in. Absent on existing profiles and when disabled. */
  paletteBridge?: boolean;
  paletteHud?: boolean;
  /** Transient read status. Never persisted as part of the profile. */
  storageStatus?: 'recovered' | 'unavailable';
}

export interface QrSession {
  sessionId: string;
  image: string;
}

export interface QrStatus {
  status: 'waiting' | 'scanned' | 'expired' | 'confirmed';
  account?: Account;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  type: 'catalog' | 'resolver' | 'lx';
  enabled?: boolean;
  resolverOrigin?: string;
  trackCount: number;
}

export interface SearchResult {
  songs: Song[];
  onlineNotice?: string;
}

export interface SearchHint {
  display: string;
  query: string;
}

export interface PlaylistResult {
  items: Playlist[];
  onlineNotice?: string;
}

export type PlaybackFailureCode = 'LOGIN_REQUIRED_FOR_FULL_STREAM' | 'FULL_STREAM_UNAVAILABLE';

export interface ResolvedAudio {
  url: string;
  durationMs: number;
  downloadAllowed: boolean;
  attribution?: string;
  licenseUrl?: string;
  providerId: string;
  providerKind: 'builtin' | 'plugin';
  providerName: string;
}

export const backupPriority = ['gd', 'fish', 'kuwo', 'kuwoDirect'] as const;
export type BackupSource = typeof backupPriority[number] | 'lx';
export type StreamRetry = BackupSource[] | 'official' | 'alternate' | 'public-release';

export interface StreamMediaInfo {
  providerName: string;
  /** Verified catalogue item that supplies audio when different from the queue item. */
  releaseSongId?: string;
  publicRelease?: true;
  /** Registered open catalogue or dynamic resolver for a NetEase selection. */
  alternate?: true;
  backupSource?: BackupSource;
  backupAttempts?: BackupSource[];
  backupRemaining?: boolean;
  pluginId?: string;
  durationMs?: number;
  attribution?: string;
  licenseUrl?: string;
  downloadToken?: string;
}

export type StreamResult =
  | { ok: true; url: string; media?: StreamMediaInfo }
  | { ok: false; code: PlaybackFailureCode; message: string; diagnostics?: import('./source-diagnostics.js').SourceNote[] };

export type UpdateState =
  | { kind: 'unavailable' }
  | { kind: 'available'; version: string }
  | { kind: 'downloading'; version: string; percent: number }
  | { kind: 'error'; version: string; message: string };

export interface MusicApi {
  search(query: string): Promise<SearchResult>;
  lyrics(source: SongSource, id: string): Promise<Lyrics>;
  songComments(id: string): Promise<SongComment[]>;
  openStageLink(kind: import('./now-playing.js').StageLink, cover?: string): Promise<void>;
  /** Request authoritative duration only for selections missing it, e.g. an old queue. */
  stream(source: SongSource, id: string, failedSources?: StreamRetry, needDuration?: boolean): Promise<StreamResult>;
  /** Best effort for the next NetEase track. An empty ID cancels the current preparation. */
  prepareNext(id: string): Promise<void>;
  download(token: string): Promise<'saved' | 'cancelled'>;
  qrStart(): Promise<QrSession>;
  qrCheck(sessionId: string): Promise<QrStatus>;
  qrCancel(sessionId: string): Promise<void>;
  account(): Promise<Account | null>;
  logout(): Promise<void>;
  saveFavoriteMode(owner: string | null, mode: FavoriteMode, merge?: boolean): Promise<void>;
  favoriteIds(owner: string): Promise<string[]>;
  favoriteSongs(owner: string, ids: string[]): Promise<Song[]>;
  setFavorite(owner: string, id: string, liked: boolean): Promise<void>;
  playlists(): Promise<PlaylistResult>;
  charts(): Promise<import('./charts.js').MusicChart[]>;
  discover(query: import('./discovery.js').DiscoveryQuery): Promise<import('./discovery.js').DiscoveryPage>;
  playlistTracks(source: PlaylistSource, id: string, mode?: 'preview'): Promise<PlaylistTrack[]>;
  plugins(): Promise<PluginInfo[]>;
  installPlugin(): Promise<PluginInfo | null>;
  uninstallPlugin(id: string): Promise<boolean>;
  uiState(): Promise<UiState>;
  saveAppearance(appearance: UiAppearance): Promise<void>;
  saveLibrary(library: UserLibrary): Promise<void>;
  desktopCommand(command: DesktopCommand): Promise<void>;
  publishDesktopLyrics(state: DesktopLyricsState): Promise<void>;
  updateStatus(): Promise<UpdateState>;
  installUpdate(): Promise<UpdateState>;
}

interface DesktopPlugins {
  setPluginEnabled(id: string, enabled: boolean): Promise<boolean>;
  paletteBridge(command: import('./palette.js').PaletteCommand): Promise<import('./palette.js').PaletteStatus>;
  paletteHud(command: import('./palette.js').PaletteHudCommand): Promise<import('./palette.js').PaletteHudStatus>;
  wallpaper(command: import('./wallpaper.js').WallpaperCommand): Promise<import('./wallpaper.js').WallpaperView>;
  wallpaperFrame(frame: import('./wallpaper.js').WallpaperFrame): Promise<void>;
  publishPalette(colors: import('./palette.js').PaletteColor[], trackChanged: boolean): Promise<void>;
}

interface DesktopDiscovery {
  localMusic(action: import('./local-music.js').FolderAction): Promise<import('./local-music.js').LocalCatalog>;
  searchHint(): Promise<SearchHint | undefined>;
  homeDaily(): Promise<Song[]>;
  homePlaylists(): Promise<Playlist[]>;
  homeNewSongs(): Promise<Song[]>;
  homeFM(): Promise<Song[]>;
}

export interface PlaylistDownloadProgress {
  total: number;
  saved: number;
  skipped: number;
  failed: number;
  stopped: boolean;
}

interface PlaylistDownloads {
  saveLyrics(source: SongSource, id: string, title: string): Promise<'saved' | 'empty' | 'cancelled'>;
  downloadPlaylist(ids: string[]): Promise<PlaylistDownloadProgress>;
  cancelPlaylistDownload(): Promise<void>;
}

export type CloudPlaylistResult = { status: 'added' | 'exists'; count: number } | { status: 'unconfirmed' };
interface PlaylistTargets {
  ownedPlaylists(owner: string, songId: string): Promise<Playlist[]>;
  addPlaylistSong(owner: string, listId: string, songId: string): Promise<CloudPlaylistResult>;
}

export interface DesktopApi extends MusicApi, GenerationApi, DesktopPlugins, DesktopDiscovery, PlaylistDownloads, PlaylistTargets, PodcastDownloads {}

export interface RendererMusicApi extends MusicApi, Partial<GenerationApi>, Partial<DesktopPlugins>, Partial<DesktopDiscovery>, Partial<PlaylistDownloads>, Partial<PlaylistTargets>, Partial<PodcastDownloads> {
  onPodcastDownload?(listener: (update: DownloadUpdate) => void): () => void;
  onPlaylistDownload?(listener: (progress: PlaylistDownloadProgress) => void): () => void;
  onPaletteStatus?(listener: (state: import('./palette.js').PaletteStatus) => void): () => void;
  onPaletteHudStatus?(listener: (state: import('./palette.js').PaletteHudStatus) => void): () => void;
  onWallpaperStatus?(listener: (state: import('./wallpaper.js').WallpaperView) => void): () => void;
  onBeforeClose?(listener: () => Promise<boolean>): void;
  onWindowState?(listener: (state: DesktopWindowState) => void): () => void;
  onTrayControl?(listener: (action: 'previous' | 'toggle' | 'next') => void): () => void;
  onUpdateStatus(listener: (state: UpdateState) => void): () => void;
}

export type ApiReply<T> = { ok: true; value: T } | { ok: false; message: string };
