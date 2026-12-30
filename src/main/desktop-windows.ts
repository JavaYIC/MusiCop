import { BrowserWindow, ipcMain, Menu, screen, Tray, type BaseWindow, type IpcMainInvokeEvent, type Rectangle, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DesktopCommand, DesktopLyricsState, DesktopOffsetChange, DesktopWindowState } from '../shared/contracts.js';
import { restrictWindowNavigation } from './player-window.js';
import { WindowsPlayer, type PlayerWindow } from './player-host.js';
import { fitWindow } from './palette-layout.js';
import { PaletteHud, type PalettePosition } from './palette-hud.js';

const lyricsUrl = 'app://player/desktop-lyrics.html';
const stateChannel = 'desktop-lyrics:state';
const offsetChannel = 'desktop-lyrics:offset';
const closeChannel = 'desktop-lyrics:close';
const presets = {
  classic: { width: 276, height: 276 },
  strip: { width: 380, height: 88 },
  cover: { width: 320, height: 380 },
  wide: { width: 560, height: 236 },
};
const normalMinimum = { width: 820, height: 560 };
const adaptiveMinimum = { width: 280, height: 78 };
const lyricsSize = { width: 560, height: 134 };
const blankLyrics: DesktopLyricsState = { title: '', line: '', translation: '', offsetMs: 0, theme: 'dark', accent: '' };

type MiniMode = keyof typeof presets;
type Position = Pick<Rectangle, 'x' | 'y'>;
type Size = Pick<Rectangle, 'width' | 'height'>;

interface WindowPreferences extends PalettePosition {
  normal?: Rectangle;
  mini?: Position;
  adaptive?: Size & { preset: Exclude<MiniMode, 'classic'> };
  lyrics?: Position;
}

function position(value: unknown): Position | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { x, y } = value as Partial<Position>;
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || Math.abs(x) > 100_000 ||
      typeof y !== 'number' || !Number.isSafeInteger(y) || Math.abs(y) > 100_000) {
    return undefined;
  }
  return { x, y };
}

function sizeOf(value: unknown, minimum: Size): Size | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { width, height } = value as Partial<Size>;
  if (typeof width !== 'number' || !Number.isSafeInteger(width) || width < minimum.width || width > 10_000 ||
      typeof height !== 'number' || !Number.isSafeInteger(height) || height < minimum.height || height > 10_000) {
    return undefined;
  }
  return { width, height };
}

function rectangle(value: unknown): Rectangle | undefined {
  const origin = position(value);
  const size = sizeOf(value, normalMinimum);
  return origin && size ? { ...origin, ...size } : undefined;
}

function readPreferences(file: string): WindowPreferences {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as (WindowPreferences & { coverSize?: Size }) | null;
    const legacy = sizeOf(data?.coverSize, { width: 240, height: 284 });
    const size = sizeOf(data?.adaptive, adaptiveMinimum);
    const preset = data?.adaptive?.preset;
    const adaptive: WindowPreferences['adaptive'] = size && (preset === 'strip' || preset === 'cover' || preset === 'wide')
      ? { ...size, preset }
      : legacy && { ...legacy, width: Math.max(legacy.width, adaptiveMinimum.width), preset: 'cover' };
    return {
      normal: rectangle(data?.normal), mini: position(data?.mini), lyrics: position(data?.lyrics),
      palette: position(data?.palette),
      paletteDock: data?.paletteDock === 'above' || data?.paletteDock === 'below' || data?.paletteDock === 'free'
        ? data.paletteDock : undefined,
      adaptive,
    };
  } catch {
    return {};
  }
}

function visibleBounds(bounds: Rectangle): Rectangle {
  return fitWindow(bounds, screen.getDisplayMatching(bounds).workArea);
}

export class DesktopWindows {
  readonly paletteHud: PaletteHud;
  private readonly preferenceFile: string;
  private readonly preferences: WindowPreferences;
  private mode?: MiniMode;
  private mini?: BaseWindow;
  private pendingMini?: MiniMode;
  private resumeMaximized = false;
  private lyricsWindow?: BrowserWindow;
  private miniTray?: Tray;
  private miniDrag?: { resize: boolean; start: Position; bounds: Rectangle };
  private placed?: { requested: Rectangle; reported: Rectangle };
  private latest = blankLyrics;
  private writeTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(
    private readonly primary: PlayerWindow,
    private readonly browserSession: Session,
    userData: string,
    dismissPalette: () => void,
  ) {
    this.preferenceFile = path.join(userData, 'desktop-windows.json');
    this.preferences = readPreferences(this.preferenceFile);
    this.paletteHud = new PaletteHud(primary, this.preferences, () => !!this.mode, this.scheduleSave, dismissPalette);
    if (this.preferences.normal) this.placePlayer(visibleBounds(this.preferences.normal));
    this.primary.on('move', this.scheduleSave);
    this.primary.on('resize', this.scheduleSave);
    this.primary.on('close', this.save);
    this.primary.on('maximize', this.publishWindowState);
    this.primary.on('unmaximize', this.publishWindowState);
    this.primary.on('enter-full-screen', this.fullscreenChanged);
    this.primary.on('leave-full-screen', this.fullscreenChanged);
    this.primary.webContents.on('did-finish-load', this.publishWindowState);
    ipcMain.handle(stateChannel, (event) => this.fromLyrics(event) ? this.latest : undefined);
    ipcMain.handle(offsetChannel, (event, change: DesktopOffsetChange) => {
      if (!this.fromLyrics(event) || this.primary.isDestroyed()) return;
      if (change === -100 || change === 100 || change === 'reset') {
        this.primary.webContents.send('music:desktop-offset', change);
      }
    });
    ipcMain.handle(closeChannel, (event) => {
      if (this.fromLyrics(event)) this.lyricsWindow?.close();
    });
  }

  private get host(): BaseWindow {
    return this.mode && this.mini ? this.mini : this.primary;
  }

  command(command: DesktopCommand): void {
    if (this.disposed || this.primary.isDestroyed()) return;
    if (command !== 'cover-drag' && command !== 'cover-release') this.miniDrag = undefined;
    switch (command) {
      case 'cover-move':
      case 'cover-resize':
        if (this.mode && this.mode !== 'classic' && this.host.isVisible()) {
          this.miniDrag = {
            resize: command === 'cover-resize',
            start: screen.getCursorScreenPoint(),
            bounds: this.playerBounds(),
          };
        }
        break;
      case 'cover-drag':
      case 'cover-release':
        this.updateMiniDrag(command === 'cover-release');
        if (command === 'cover-release') this.miniDrag = undefined;
        break;
      case 'minimize':
        this.host.minimize();
        break;
      case 'maximize':
        if (this.mode || this.primary.isFullScreen()) break;
        if (this.primary.isMaximized()) this.primary.unmaximize();
        else this.primary.maximize();
        break;
      case 'close':
        if (this.mode && this.mode !== 'classic') this.hideAdaptiveMini();
        else this.primary.close();
        break;
      case 'normal':
        this.pendingMini = undefined;
        this.restoreNormal();
        break;
      case 'fullscreen':
      case 'exit-fullscreen':
        if (!this.mode) this.primary.setFullScreen(command === 'fullscreen');
        break;
      case 'lyrics':
        this.toggleLyrics();
        break;
      case 'classic':
      case 'strip':
      case 'cover':
      case 'wide':
        this.showMini(command);
        break;
    }
  }

  publish(state: DesktopLyricsState): void {
    if (this.disposed || (!state.timing && !this.latest.timing && state.title === this.latest.title && state.line === this.latest.line &&
        state.translation === this.latest.translation && state.offsetMs === this.latest.offsetMs &&
        state.theme === this.latest.theme && state.accent === this.latest.accent &&
        state.language === this.latest.language)) return;
    this.latest = state;
    const window = this.lyricsWindow;
    if (window && !window.isDestroyed()) window.webContents.send(stateChannel, state);
  }

  setLanguage(language: DesktopLyricsState['language']): void {
    this.publish({ ...this.latest, language });
    if (language) this.paletteHud.setLanguage(language);
  }

  dispose(): void {
    if (this.disposed) return;
    this.save();
    this.disposed = true;
    this.paletteHud.dispose();
    this.clearTray();
    this.primary.removeListener('move', this.scheduleSave);
    this.primary.removeListener('resize', this.scheduleSave);
    this.mini?.removeListener('move', this.scheduleSave);
    this.mini?.removeListener('resize', this.scheduleSave);
    this.primary.removeListener('close', this.save);
    this.primary.removeListener('maximize', this.publishWindowState);
    this.primary.removeListener('unmaximize', this.publishWindowState);
    this.primary.removeListener('enter-full-screen', this.fullscreenChanged);
    this.primary.removeListener('leave-full-screen', this.fullscreenChanged);
    for (const channel of [stateChannel, offsetChannel, closeChannel]) ipcMain.removeHandler(channel);
    if (this.lyricsWindow && !this.lyricsWindow.isDestroyed()) this.lyricsWindow.close();
  }

  private readonly fullscreenChanged = (): void => {
    // Electron can still report the previous state inside the native event.
    setImmediate(() => {
      if (this.disposed || this.primary.isDestroyed()) return;
      if (this.pendingMini && !this.primary.isFullScreen()) {
        const mode = this.pendingMini;
        this.pendingMini = undefined;
        this.showMini(mode);
      } else this.publishWindowState();
    });
  };

  private readonly clearTray = (): void => {
    this.mini?.removeListener('show', this.clearTray);
    this.miniTray?.destroy();
    this.miniTray = undefined;
  };

  private hideAdaptiveMini(): void {
    const win = this.host;
    if (this.miniTray) return;
    if (process.platform !== 'win32') return win.minimize();
    const show = () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
    };
    try {
      const en = this.latest.language === 'en';
      const tray = new Tray(path.join(__dirname, '..', 'media', 'musicop.ico'));
      this.miniTray = tray;
      tray.setToolTip('MusiCop');
      tray.on('click', show);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: en ? 'Show mini player' : '显示迷你播放器', click: show },
        { label: en ? 'Restore main window' : '恢复主窗口', click: () => { show(); this.command('normal'); } },
        { type: 'separator' },
        { label: en ? 'Quit' : '退出', click: () => { show(); win.close(); } },
      ]));
      win.once('show', this.clearTray);
      win.hide();
    } catch {
      // Keep a taskbar entry if the notification area is unavailable.
      this.clearTray();
      win.minimize();
    }
  }

  // Windows rounds the reported rectangle outwards at fractional scale factors.
  // Feeding that back into setBounds grows the window on every drag or restart.
  // An external resize supersedes the last requested rectangle.
  private playerBounds(): Rectangle {
    const bounds = this.mode ? this.host.getBounds() : this.primary.getNormalBounds();
    const placed = this.placed;
    if (!placed) return bounds;
    const { requested, reported } = placed;
    return {
      x: bounds.x === reported.x ? requested.x : bounds.x,
      y: bounds.y === reported.y ? requested.y : bounds.y,
      width: bounds.width === reported.width ? requested.width : bounds.width,
      height: bounds.height === reported.height ? requested.height : bounds.height,
    };
  }

  private placePlayer(bounds: Rectangle): void {
    const win = this.host;
    const changingScale = process.platform === 'win32' &&
      screen.getDisplayMatching(win.getBounds()).scaleFactor !== screen.getDisplayMatching(bounds).scaleFactor;
    win.setBounds(bounds);
    // The first move can use the previous monitor's non-client metrics and minimum size.
    if (changingScale) win.setBounds(bounds);
    if (process.platform === 'win32') this.placed = { requested: bounds, reported: win.getBounds() };
  }

  // Read coordinates in the main process, in the same units as the window.
  // Anchoring every frame to the original rectangle avoids accumulating DPI rounding errors.
  private updateMiniDrag(end: boolean): void {
    if (!this.miniDrag || !this.mode || this.mode === 'classic' || !this.host.isVisible()) return;
    const { start, bounds, resize } = this.miniDrag;
    const point = screen.getCursorScreenPoint();
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    if (resize) {
      const area = screen.getDisplayMatching(bounds).workArea;
      const width = Math.max(adaptiveMinimum.width, Math.min(bounds.width + dx, area.x + area.width - bounds.x));
      const height = Math.max(adaptiveMinimum.height, Math.min(bounds.height + dy, area.y + area.height - bounds.y));
      this.placePlayer({ ...bounds, width, height });
    } else {
      const next = visibleBounds({ ...bounds, x: bounds.x + dx, y: bounds.y + dy });
      this.placePlayer(this.paletteHud.movePlayer(next, end));
      if (end) this.paletteHud.reflow();
    }
  }

  private showMini(mode: MiniMode): void {
    if (mode === 'classic' && mode === this.mode) return;
    const main = this.primary;
    if (main.isFullScreen()) {
      this.pendingMini = mode;
      main.setFullScreen(false);
      return;
    }
    this.capture();
    if (!this.mode) {
      this.resumeMaximized = main.isMaximized();
      if (main instanceof WindowsPlayer) {
        if (!this.mini) {
          this.mini = main.miniWindow();
          this.mini.on('move', this.scheduleSave);
          this.mini.on('resize', this.scheduleSave);
          this.paletteHud.watchMini(this.mini);
        }
      } else if (this.resumeMaximized) main.unmaximize();
    }
    const { workArea } = screen.getDisplayMatching(main.getNormalBounds());
    // Reopening restores the last size. A layout button always requests a fresh preset,
    // even if resizing has moved the window away from that preset's layout.
    const saved = this.preferences.adaptive;
    const size = !this.mode && saved?.preset === mode
      ? { width: saved.width, height: saved.height } : presets[mode];
    const origin = this.preferences.mini ?? {
      x: workArea.x + workArea.width - size.width - 24,
      y: workArea.y + 24,
    };
    this.mode = mode;
    const win = this.host;
    if (win.isMinimized()) win.restore();
    win.setResizable(true);
    const bounds = visibleBounds({ ...origin, ...size });
    const minimum = mode === 'classic' ? bounds : adaptiveMinimum;
    win.setMinimumSize(Math.min(bounds.width, minimum.width), Math.min(bounds.height, minimum.height));
    this.placePlayer(bounds);
    win.setMaximizable(false);
    if (mode === 'classic') win.setResizable(false);
    win.setAlwaysOnTop(true);
    if (main instanceof WindowsPlayer) main.present(win);
    this.publishWindowState();
    this.scheduleSave();
  }

  private restoreNormal(): void {
    if (!this.mode) return;
    this.capture();
    this.mode = undefined;
    this.placed = undefined;
    const win = this.primary;
    if (win instanceof WindowsPlayer) {
      this.clearTray();
      win.present(win);
      this.publishWindowState();
      this.scheduleSave();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.setResizable(true);
    win.setMinimumSize(normalMinimum.width, normalMinimum.height);
    win.setMaximizable(true);
    win.setAlwaysOnTop(false);
    if (this.preferences.normal) this.placePlayer(visibleBounds(this.preferences.normal));
    if (this.resumeMaximized) win.maximize();
    this.resumeMaximized = false;
    this.publishWindowState();
    this.scheduleSave();
  }

  private readonly publishWindowState = (): void => {
    if (this.primary.isDestroyed() || this.primary.webContents.isDestroyed()) return;
    this.paletteHud.reflow();
    const state: DesktopWindowState = {
      maximized: this.host.isMaximized(),
      fullscreen: this.host.isFullScreen(),
      lyricsVisible: Boolean(this.lyricsWindow && !this.lyricsWindow.isDestroyed()),
      mode: this.mode ?? 'normal',
    };
    this.primary.webContents.send('music:window-state', state);
  };

  private toggleLyrics(): void {
    if (this.lyricsWindow && !this.lyricsWindow.isDestroyed()) {
      this.lyricsWindow.close();
      return;
    }
    const { workArea } = screen.getDisplayMatching(this.primary.getBounds());
    const origin = this.preferences.lyrics ?? {
      x: workArea.x + Math.round((workArea.width - lyricsSize.width) / 2),
      y: workArea.y + workArea.height - lyricsSize.height - 18,
    };
    const window = new BrowserWindow({
      ...visibleBounds({ ...origin, ...lyricsSize }),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      show: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      hasShadow: false,
      title: this.latest.language === 'en' ? 'MusiCop · Desktop lyrics' : 'MusiCop · 桌面歌词',
      icon: path.join(__dirname, '..', 'media', 'musicop.ico'),
      webPreferences: {
        session: this.browserSession,
        preload: path.join(__dirname, '..', 'preload', 'desktop-lyrics.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    this.lyricsWindow = window;
    this.primary.webContents.setBackgroundThrottling(false);
    restrictWindowNavigation(window);
    window.on('move', this.scheduleSave);
    window.on('close', this.save);
    window.once('closed', () => {
      if (this.lyricsWindow !== window) return;
      this.lyricsWindow = undefined;
      this.publishWindowState();
      if (!this.primary.isDestroyed()) this.primary.webContents.setBackgroundThrottling(true);
    });
    window.webContents.once('did-finish-load', () => {
      if (this.lyricsWindow === window && !window.isDestroyed()) window.webContents.send(stateChannel, this.latest);
    });
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) window.showInactive();
      this.publishWindowState();
    });
    void window.loadURL(lyricsUrl).catch(() => {
      if (!window.isDestroyed()) window.close();
    });
  }

  private fromLyrics(event: IpcMainInvokeEvent): boolean {
    const window = this.lyricsWindow;
    return !this.disposed && Boolean(window && !window.isDestroyed() && event.sender === window.webContents &&
      event.senderFrame === event.sender.mainFrame && event.senderFrame?.url === lyricsUrl);
  }

  private capture(): void {
    if (!this.primary.isDestroyed() && !this.primary.isFullScreen()) {
      if (this.mode) {
        if (!this.host.isMinimized()) {
          const bounds = this.playerBounds();
          this.preferences.mini = position(bounds);
          const size = sizeOf(bounds, adaptiveMinimum);
          if (this.mode !== 'classic' && size) this.preferences.adaptive = { ...size, preset: this.mode };
        }
      } else {
        this.preferences.normal = rectangle(this.playerBounds()) ?? this.preferences.normal;
      }
    }
    if (this.lyricsWindow && !this.lyricsWindow.isDestroyed()) {
      this.preferences.lyrics = position(this.lyricsWindow.getBounds());
    }
  }

  private readonly scheduleSave = (): void => {
    clearTimeout(this.writeTimer);
    if (!this.disposed) this.writeTimer = setTimeout(this.save, 220);
  };

  private readonly save = (): void => {
    clearTimeout(this.writeTimer);
    if (this.disposed) return;
    this.capture();
    const temporary = this.preferenceFile + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(this.preferences), { flag: 'wx' });
      renameSync(temporary, this.preferenceFile);
    } catch {
      try { rmSync(temporary, { force: true }); } catch { /* Window positions are optional. */ }
    }
  };
}
