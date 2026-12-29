import type { PaletteColor } from './palette.js';

export type WallpaperTarget = 'primary' | 'all' | 'selected';
export type WallpaperMatch = 'palette' | 'dominant';
export interface WallpaperSettings {
  enabled: boolean;
  target: WallpaperTarget;
  match: WallpaperMatch;
  restore: boolean;
  restoreExit: boolean;
  folder?: string;
  monitors: Record<string, { selected: boolean; folder?: string }>;
}

export type WallpaperCommand =
  | { action: 'status' | 'refresh' | 'shuffle' }
  | { action: 'enable' | 'restore' | 'restoreExit'; value: boolean }
  | { action: 'target'; value: WallpaperTarget }
  | { action: 'match'; value: WallpaperMatch }
  | { action: 'choose' | 'clear'; id?: string }
  | { action: 'select'; id: string; value: boolean }
  | { action: 'resume'; id: string };

export interface WallpaperFrame {
  sequence: number;
  playing: boolean;
  colors: PaletteColor[];
  next?: PaletteColor[];
}

export type ScreenState = 'idle' | 'managed' | 'protected' | 'missing' | 'failed' | 'noFolder' | 'empty';
export interface WallpaperScreen {
  id: string;
  primary: boolean;
  width: number;
  height: number;
  selected: boolean;
  folder?: string;
  count: number;
  state: ScreenState;
  image?: string;
}
export interface WallpaperView {
  enabled: boolean;
  target: WallpaperTarget;
  match: WallpaperMatch;
  restore: boolean;
  restoreExit: boolean;
  folder?: string;
  blocked: '' | 'dynamic' | 'span' | 'unavailable' | 'storage' | 'indexFailed';
  phase: 'off' | 'indexing' | 'paused' | 'noCover' | 'waiting' | 'applied';
  screens: WallpaperScreen[];
  total: number;
  done: number;
  skipped: number;
  prepared: boolean;
  canShuffle: boolean;
}
