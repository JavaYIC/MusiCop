import { BrowserWindow, ipcMain, Menu, screen, Tray, type Display, type IpcMainInvokeEvent, type Rectangle, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DesktopCommand, DesktopLyricsState, DesktopOffsetChange, DesktopWindowState } from '../shared/contracts.js';
import { adaptiveMinimum, fitMiniWidth } from '../shared/mini-layout.js';
import { restrictWindowNavigation } from './player-window.js';
import { fitWindow } from './palette-layout.js';
import { miniBounds, miniOrigin, resizeMini } from './mini-geometry.js';
import { PaletteHud, type PalettePosition } from './palette-hud.js';

const lyricsUrl = 'app://player/desktop-lyrics.html';
const stateChannel = 'desktop-lyrics:state';
const offsetChannel = 'desktop-lyrics:offset';
const closeChannel = 'desktop-lyrics:close';
const presets = {
  classic: { width: 276, height: 276 },
  strip: { width: adaptiveMinimum.width, height: 88 },
  cover: { width: 320, height: 380 },
  wide: { width: 560, height: 236 },
};
const normalMinimum = { width: 820, height: 560 };
const lyricsSize = { width: 560, height: 134 };
const blankLyrics: DesktopLyricsState = { title: '', line: '', translation: '', offsetMs: 0, theme: 'dark', accent: '' };

type MiniMode = keyof typeof presets;
type Position = Pick<Rectangle, 'x' | 'y'>;
type Size = Pick<Rectangle, 'width' | 'height'>;

const pixelSizedMini = process.platform === 'win32';
const miniScale = (display: Display) => pixelSizedMini ? display.scaleFactor : 1;

interface MiniFrame {
  size: Size; // Preferred physical pixels on Windows, DIPs elsewhere.
  bounds: Rectangle; // The precise DIP request for the window and its docked palette.
  scale: number;
  reported?: Rectangle; // Electron can expand the request by 1–2 DIPs on readback.
}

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
      ? { ...fitMiniWidth(size), preset }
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
  private pendingMini?: MiniMode;
  private nativeFullscreen = false;
  private resumeMaximized = false;
  private lyricsWindow?: BrowserWindow;
  private tray?: Tray;
  private trayMenuKey = '';
  private miniFrame?: MiniFrame;
  private miniDrag?: { resize: boolean; start: Position; frame: MiniFrame };
  private latest = blankLyrics;
  private writeTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(
    private readonly primary: BrowserWindow,
    private readonly browserSession: Session,
    userData: string,
    dismissPalette: () => void,
  ) {
    this.preferenceFile = path.join(userData, 'desktop-windows.json');
    this.preferences = readPreferences(this.preferenceFile);
    this.primary.on('move', this.geometryChanged);
    this.primary.on('resize', this.geometryChanged);
    screen.on('display-metrics-changed', this.displayChanged);
    screen.on('display-removed', this.displayChanged);
    this.paletteHud = new PaletteHud(primary, this.preferences, () => this.miniFrame?.bounds, this.scheduleSave, dismissPalette);
    if (this.preferences.normal) this.primary.setBounds(visibleBounds(this.preferences.normal));
    this.primary.on('close', this.save);
    this.primary.on('maximize', this.publishWindowState);
    this.primary.on('unmaximize', this.publishWindowState);
    this.primary.on('enter-full-screen', this.enteredFullscreen);
    this.primary.on('leave-full-screen', this.leftFullscreen);
    this.primary.webContents.on('did-finish-load', this.publishWindowState);
    this.createTray();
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

  command(command: DesktopCommand): void {
    if (this.disposed || this.primary.isDestroyed()) return;
    if (command !== 'cover-drag' && command !== 'cover-release') this.miniDrag = undefined;
    switch (command) {
      case 'cover-move':
      case 'cover-resize':
        if (this.miniFrame && this.primary.isVisible() && (this.mode !== 'classic' || command === 'cover-move')) {
          this.miniDrag = {
            resize: command === 'cover-resize',
            start: screen.getCursorScreenPoint(),
            frame: this.miniFrame,
          };
        }
        break;
      case 'cover-drag':
      case 'cover-release':
        this.updateMiniDrag(command === 'cover-release');
        if (command === 'cover-release') this.miniDrag = undefined;
        break;
      case 'minimize':
        this.primary.minimize();
        break;
      case 'maximize':
        if (this.mode || this.fullscreen) break;
        if (this.primary.isMaximized()) this.primary.unmaximize();
        else this.primary.maximize();
        break;
      case 'close':
        if (this.tray || (this.mode && this.mode !== 'classic')) this.hideToTray();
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
    const previous = this.latest;
    this.latest = state;
    if (state.title !== previous.title) {
      this.tray?.setToolTip(state.title ? ('MusiCop · ' + state.title).slice(0, 127) : 'MusiCop');
    }
    if (state.language !== previous.language) this.updateTrayMenu();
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
    this.tray?.destroy();
    this.tray = undefined;
    this.primary.removeListener('move', this.geometryChanged);
    this.primary.removeListener('resize', this.geometryChanged);
    screen.removeListener('display-metrics-changed', this.displayChanged);
    screen.removeListener('display-removed', this.displayChanged);
    this.primary.removeListener('close', this.save);
    this.primary.removeListener('maximize', this.publishWindowState);
    this.primary.removeListener('unmaximize', this.publishWindowState);
    this.primary.removeListener('enter-full-screen', this.enteredFullscreen);
    this.primary.removeListener('leave-full-screen', this.leftFullscreen);
    for (const channel of [stateChannel, offsetChannel, closeChannel]) ipcMain.removeHandler(channel);
    if (this.lyricsWindow && !this.lyricsWindow.isDestroyed()) this.lyricsWindow.close();
  }

  // On Windows without WS_THICKFRAME, Electron can return false from
  // isFullScreen() even while the native window covers the whole monitor.
  private get fullscreen(): boolean {
    return process.platform === 'win32' ? this.nativeFullscreen : this.primary.isFullScreen();
  }

  private readonly enteredFullscreen = (): void => this.fullscreenChanged(true);
  private readonly leftFullscreen = (): void => this.fullscreenChanged(false);

  private fullscreenChanged(active: boolean): void {
    this.nativeFullscreen = active;
    // Electron can still report the previous state inside the native event.
    setImmediate(() => {
      if (this.disposed || this.primary.isDestroyed()) return;
      if (this.pendingMini && !this.fullscreen) {
        const mode = this.pendingMini;
        this.pendingMini = undefined;
        this.showMini(mode);
      } else this.publishWindowState();
    });
  }

  private readonly reveal = (): void => {
    const win = this.primary;
    if (this.disposed || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  private hideToTray(): void {
    if (this.tray) this.primary.hide();
    else this.primary.minimize();
  }

  private createTray(): void {
    if (process.platform !== 'win32') return;
    try {
      const tray = new Tray(path.join(__dirname, '..', 'media', 'musicop.ico'));
      this.tray = tray;
      tray.setToolTip('MusiCop');
      tray.on('click', this.reveal);
      this.updateTrayMenu();
    } catch {
      // Keep a taskbar entry if the notification area is unavailable.
      this.tray?.destroy();
      this.tray = undefined;
    }
  }

  private updateTrayMenu(): void {
    if (!this.tray) return;
    const en = this.latest.language === 'en';
    const lyrics = Boolean(this.lyricsWindow && !this.lyricsWindow.isDestroyed());
    const key = [en, Boolean(this.mode), lyrics].join(':');
    if (this.trayMenuKey === key) return;
    const control = (action: 'previous' | 'toggle' | 'next') => () => {
      if (!this.primary.isDestroyed() && !this.primary.webContents.isDestroyed()) {
        this.primary.webContents.send('music:tray-control', action);
      }
    };
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: en ? 'Show main window' : '显示主窗口', click: () => { this.reveal(); this.command('normal'); } },
      { label: en ? 'Hide to tray' : '收起到托盘', click: () => this.hideToTray() },
      { label: en ? 'Mini player' : '迷你播放器', type: 'checkbox', checked: Boolean(this.mode),
        click: () => { this.reveal(); this.command(this.mode ? 'normal' : 'strip'); } },
      { label: en ? 'Desktop lyrics' : '桌面歌词', type: 'checkbox', checked: lyrics, click: () => this.command('lyrics') },
      { type: 'separator' },
      { label: en ? 'Previous' : '上一首', click: control('previous') },
      { label: en ? 'Play / Pause' : '播放 / 暂停', click: control('toggle') },
      { label: en ? 'Next' : '下一首', click: control('next') },
      { type: 'separator' },
      { label: en ? 'Quit MusiCop' : '退出 MusiCop', click: () => { this.reveal(); this.primary.close(); } },
    ]));
    this.trayMenuKey = key;
  }

  private placeMini(bounds: Rectangle, size: Size, scale: number): void {
    const win = this.primary;
    const classic = this.mode === 'classic';
    const changingScale = this.miniFrame?.scale !== scale;
    const frame: MiniFrame = { bounds, size, scale };
    this.miniFrame = frame;
    const minimum = classic ? presets.classic : adaptiveMinimum;
    const width = Math.min(bounds.width, Math.floor(minimum.width / scale));
    const height = Math.min(bounds.height, Math.floor(minimum.height / scale));
    if (classic && changingScale) win.setResizable(true);
    // A larger minimum applied on the source monitor would use its old DPI.
    // Lower constraints before moving, raise them only on the destination.
    const [oldWidth, oldHeight] = win.getMinimumSize();
    if (oldWidth > width || oldHeight > height) {
      win.setMinimumSize(Math.min(oldWidth, width), Math.min(oldHeight, height));
    }
    win.setBounds(bounds);
    if (oldWidth < width || oldHeight < height) win.setMinimumSize(width, height);
    // With unchanged physical dimensions Windows may omit WM_SIZE at a DPI
    // boundary. Electron then keeps the previous viewport and clips the controls.
    // Request a layout only when the content still differs by more than rounding.
    if (pixelSizedMini && changingScale) {
      const content = win.getContentBounds();
      if (Math.abs(content.width - bounds.width) > 2 || Math.abs(content.height - bounds.height) > 2) {
        win.setBounds({ ...bounds, width: bounds.width + 1 });
        win.setBounds(bounds);
      }
    }
    if (classic && win.isResizable()) win.setResizable(false);
    frame.reported = win.getBounds();
  }

  private readonly displayChanged = (): void => {
    if (!this.miniFrame || this.primary.isDestroyed() || this.primary.isMinimized()) return;
    const { bounds, size } = this.miniFrame;
    const display = screen.getDisplayMatching(bounds);
    const scale = miniScale(display);
    this.placeMini(miniBounds(bounds, size, scale, display.bounds, display.workArea), size, scale);
    this.paletteHud.reflow();
  };

  private readonly geometryChanged = (): void => {
    this.scheduleSave();
    const frame = this.miniFrame;
    if (!frame?.reported || this.miniDrag || this.primary.isMinimized()) return;
    const next = this.primary.getBounds();
    const old = frame.reported;
    const moved = old.x !== next.x || old.y !== next.y;
    const resized = old.width !== next.width || old.height !== next.height;
    if (!moved && !resized) return;
    const display = screen.getDisplayMatching(next);
    const scale = miniScale(display);
    if (scale !== frame.scale) {
      this.placeMini(miniBounds(next, frame.size, scale, display.bounds, display.workArea), frame.size, scale);
      return;
    }
    // For a native edge resize keep the untouched axis exactly as it was.
    // The content dimensions avoid a second round of global-coordinate rounding.
    const size = { ...frame.size };
    if (resized && this.mode !== 'classic') {
      const content = this.primary.getContentBounds();
      if (old.width !== next.width) size.width = Math.max(adaptiveMinimum.width, Math.round(content.width * scale));
      if (old.height !== next.height) size.height = Math.max(adaptiveMinimum.height, Math.round(content.height * scale));
      const fitted = fitMiniWidth(size, frame.size);
      if (fitted.width !== size.width) {
        // Preserve the right edge for a left-edge resize, but allow moves
        // that also request a different width (for example a display snap).
        const fromLeft = old.x !== next.x && old.x + old.width === next.x + next.width;
        const origin = fromLeft
          ? { x: frame.bounds.x + frame.bounds.width - Math.floor(fitted.width / scale), y: next.y }
          : next;
        this.placeMini(miniBounds(origin, fitted, scale, display.bounds, display.workArea), fitted, scale);
        this.publishWindowState();
        return;
      }
    }
    this.miniFrame = { bounds: next, size, scale, reported: next };
    if (resized && pixelSizedMini) this.publishWindowState();
  };

  private updateMiniDrag(end: boolean): void {
    if (!this.miniDrag || !this.mode || !this.primary.isVisible()) return;
    const { start, frame, resize } = this.miniDrag;
    const point = screen.getCursorScreenPoint();
    const display = resize ? screen.getDisplayMatching(frame.bounds) : screen.getDisplayNearestPoint(point);
    const scale = miniScale(display);
    const size = resize ? resizeMini(frame.size, point.x - start.x, point.y - start.y, frame.scale,
      frame.bounds, display.workArea) : frame.size;
    const origin = resize ? frame.bounds : miniOrigin(point, start, frame.bounds, frame.scale, scale);
    const next = miniBounds(origin, size, scale, display.bounds, display.workArea);
    const target = resize || this.mode === 'classic' ? next : this.paletteHud.movePlayer(next, end);
    this.placeMini(target, size, scale);
    if (end && pixelSizedMini && (resize || scale !== frame.scale)) this.publishWindowState();
    else if (end) this.paletteHud.reflow();
  }

  private showMini(mode: MiniMode): void {
    if (mode === 'classic' && mode === this.mode) return;
    const win = this.primary;
    if (this.fullscreen) {
      this.pendingMini = mode;
      win.setFullScreen(false);
      return;
    }
    this.capture();
    if (!this.mode) {
      this.resumeMaximized = win.isMaximized();
      if (this.resumeMaximized) win.unmaximize();
    }
    const display = this.preferences.mini ? screen.getDisplayNearestPoint(this.preferences.mini)
      : screen.getDisplayMatching(win.getNormalBounds());
    const { workArea } = display;
    const scale = miniScale(display);
    // Reopening restores the last size. A layout button always requests a fresh preset,
    // even if resizing has moved the window away from that preset's layout.
    const saved = this.preferences.adaptive;
    const size = !this.mode && saved?.preset === mode
      ? { width: saved.width, height: saved.height } : presets[mode];
    const origin = this.preferences.mini ?? {
      x: workArea.x + workArea.width - Math.round(size.width / scale) - 24,
      y: workArea.y + 24,
    };
    this.mode = mode;
    this.miniFrame = undefined;
    if (win.isMinimized()) win.restore();
    win.setResizable(true);
    this.placeMini(miniBounds(origin, size, scale, display.bounds, workArea), size, scale);
    win.setMaximizable(false);
    win.setAlwaysOnTop(true);
    this.publishWindowState();
    this.scheduleSave();
  }

  private restoreNormal(): void {
    if (!this.mode) return;
    this.capture();
    this.mode = undefined;
    this.miniFrame = undefined;
    const win = this.primary;
    if (win.isMinimized()) win.restore();
    win.setResizable(true);
    win.setMaximizable(true);
    win.setAlwaysOnTop(false);
    if (this.preferences.normal) win.setBounds(visibleBounds(this.preferences.normal));
    win.setMinimumSize(normalMinimum.width, normalMinimum.height);
    if (this.resumeMaximized) win.maximize();
    this.resumeMaximized = false;
    this.publishWindowState();
    this.scheduleSave();
  }

  private readonly publishWindowState = (): void => {
    if (this.primary.isDestroyed() || this.primary.webContents.isDestroyed()) return;
    this.updateTrayMenu();
    this.paletteHud.reflow();
    const state: DesktopWindowState = {
      trayAvailable: Boolean(this.tray),
      maximized: this.primary.isMaximized(),
      fullscreen: this.fullscreen,
      lyricsVisible: Boolean(this.lyricsWindow && !this.lyricsWindow.isDestroyed()),
      mode: this.mode ?? 'normal',
      miniPixels: pixelSizedMini ? this.miniFrame?.size : undefined,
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
    if (!this.primary.isDestroyed() && !this.fullscreen) {
      if (this.mode) {
        if (!this.primary.isMinimized()) {
          this.preferences.mini = position(this.miniFrame?.bounds ?? this.primary.getBounds());
          const size = sizeOf(this.miniFrame?.size, adaptiveMinimum);
          if (this.mode !== 'classic' && size) this.preferences.adaptive = { ...size, preset: this.mode };
        }
      } else {
        this.preferences.normal = rectangle(this.primary.getNormalBounds()) ?? this.preferences.normal;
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
