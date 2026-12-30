import { BrowserWindow, clipboard, ipcMain, screen } from 'electron';
import type { BaseWindow, IpcMainEvent, IpcMainInvokeEvent, Point, Rectangle } from 'electron';
import type { PlayerWindow } from './player-host.js';
import path from 'node:path';
import type { Language } from '../shared/contracts.js';
import type { PaletteColor, PaletteDrag, PaletteHudFrame, PaletteHudStatus } from '../shared/palette.js';
import { MiniFrame } from './mini-frame.js';
import { attachPalette, attachPlayer, freePalette, type PalettePlacement } from './palette-layout.js';
import { playerUrl, restrictWindowNavigation } from './player-window.js';

const url = 'app://player/palette-hud.html';
const copyChannel = 'palette-hud:copy';
const dragChannel = 'palette-hud:drag';
type Side = PalettePlacement['side'];

export interface PalettePosition {
  palette?: Point;
  paletteDock?: Side;
}

interface Drag {
  origin: Point;
  grip: Point;
  preview?: PalettePlacement;
}

export class PaletteHud {
  private window?: BrowserWindow;
  private phase: PaletteHudStatus = 'off';
  private colors: PaletteColor[] = [];
  private language: Language = 'zh-CN';
  private ready = false;
  private quitting = false;
  private side: Side = 'free';
  private drag?: Drag;
  private playerSnap?: 'above' | 'below';
  private frame?: MiniFrame;
  private mini?: BaseWindow;

  constructor(
    private readonly primary: PlayerWindow,
    private readonly saved: PalettePosition,
    private readonly isMini: () => boolean,
    private readonly save: () => void,
    private readonly dismiss: () => void,
  ) {
    ipcMain.handle(copyChannel, (event, hex: unknown) => {
      if (!this.owns(event) || typeof hex !== 'string' || !this.colors.some(item => item.hex === hex)) return false;
      try { clipboard.writeText(hex); return true; }
      catch { return false; }
    });
    ipcMain.on(dragChannel, this.receiveDrag);
    screen.on('display-removed', this.reflow);
    screen.on('display-added', this.reflow);
    screen.on('display-metrics-changed', this.reflow);
    if (process.platform !== 'win32') this.watchMini(primary);
  }

  watchMini(win: BaseWindow): void {
    this.mini = win;
    if (process.platform === 'win32') this.frame = new MiniFrame(win);
    win.on('move', this.reflow);
    win.on('resize', this.reflow);
    win.on('hide', this.reflow);
    win.on('show', this.reflow);
    win.on('minimize', this.reflow);
    win.on('restore', this.reflow);
  }

  get status(): PaletteHudStatus { return this.phase; }

  private setStatus(phase: PaletteHudStatus): void {
    if (this.phase === phase) return;
    this.phase = phase;
    if (this.primary.isDestroyed()) return;
    const contents = this.primary.webContents;
    if (!contents.isDestroyed() && contents.getURL() === playerUrl) contents.send('music:palette-hud-status', phase);
  }

  private owns(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const win = this.window;
    return !!win && !win.isDestroyed() && win.isVisible() && event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame && event.senderFrame?.url === url;
  }

  enable(): void {
    this.setStatus('on');
  }

  disable(): void {
    this.release();
    this.setStatus('off');
  }

  // Electron can close auxiliary windows before the main window finishes its save prompt.
  setQuitting(quitting: boolean): void {
    if (quitting === this.quitting) return;
    this.quitting = quitting;
    // Detach the old native window synchronously. Its eventual "closed" can race
    // a cancelled quit and must never dismiss the replacement or clear the switch.
    if (quitting) this.detachWindow();
    else {
      this.publish(this.colors);
      this.syncFrame();
    }
  }

  setLanguage(language: Language): void {
    if (language === this.language) return;
    this.language = language;
    this.send();
  }

  reset(): void {
    this.drag = undefined;
    this.saved.palette = undefined;
    this.saved.paletteDock = undefined;
    this.save();
    this.reflow();
  }

  publish(colors: PaletteColor[]): void {
    if (this.phase !== 'on') return;
    this.colors = colors;
    if (this.quitting) return;
    if (!colors.length) {
      this.drag = undefined;
      this.playerSnap = undefined;
      this.window?.hide();
      this.syncFrame();
      this.send();
      return;
    }
    if (!this.window) {
      try { this.open(); } catch { this.fail(); }
    } else this.show();
  }

  private open(): void {
    const win = this.window = new BrowserWindow({
      ...this.placement().bounds,
      show: false, alwaysOnTop: true, skipTaskbar: true,
      frame: false, thickFrame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, fullscreenable: false, maximizable: false, minimizable: false,
      title: 'MusiCop',
      webPreferences: {
        session: this.primary.webContents.session,
        preload: path.join(__dirname, '..', 'preload', 'palette-hud.js'),
        sandbox: true, nodeIntegration: false, contextIsolation: true, spellcheck: false,
      },
    });
    restrictWindowNavigation(win);
    win.once('closed', () => {
      // Only an explicit close of the floating window should change the preference.
      if (this.window !== win) return;
      this.window = undefined;
      this.disable();
      this.dismiss();
    });
    win.webContents.on('did-finish-load', () => {
      if (this.window !== win) return;
      if (win.webContents.getURL() !== url) return this.fail();
      this.ready = true;
      this.show();
    });
    const failed = () => { if (win === this.window) this.fail(); };
    win.webContents.on('render-process-gone', failed);
    void win.loadURL(url).catch(failed);
  }

  private show(): void {
    const win = this.window;
    if (!win || !this.ready || !this.colors.length) return;
    if (!this.drag) this.place(this.placement(), false);
    this.send();
    if (!win.isVisible()) win.showInactive();
    this.syncFrame();
  }

  private send(): void {
    const win = this.window;
    if (!this.ready || !win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    const frame: PaletteHudFrame = { colors: this.colors, language: this.language, side: this.side };
    win.webContents.send('palette-hud:frame', frame);
  }

  private player(): Rectangle | undefined {
    const win = this.mini;
    if (win && this.isMini() && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) return win.getBounds();
  }

  private placement(): PalettePlacement {
    const player = this.player();
    const { palette: origin, paletteDock: side } = this.saved;
    if (player && side !== 'free') {
      const area = screen.getDisplayMatching(player).workArea;
      const dock = attachPalette(player, area, side ?? 'above');
      if (dock) return dock;
    }
    const display = origin ? screen.getDisplayNearestPoint(origin) : screen.getDisplayMatching(this.primary.getNormalBounds());
    return { side: 'free', bounds: freePalette(this.colors.length, display.workArea, origin) };
  }

  private place(placement: PalettePlacement, notify = true): void {
    const win = this.window;
    if (!win) return;
    // A fixed native minimum/maximum rounds the docked width back to whole DIPs.
    // The strip still has no resize frame. Restore its fixed size on detachment.
    if (process.platform === 'win32' && win.isResizable() !== (placement.side !== 'free')) {
      win.setResizable(placement.side !== 'free');
    }
    const old = win.getBounds();
    const { x, y, width, height } = placement.bounds;
    if (x !== old.x || y !== old.y || width !== old.width || height !== old.height) win.setBounds(placement.bounds);
    if (this.side !== placement.side) {
      this.side = placement.side;
      if (notify) this.send();
    }
    this.syncFrame();
  }

  private syncFrame(): void {
    this.frame?.sync(this.isMini() && !this.quitting, this.window, this.side);
  }

  readonly reflow = (): void => {
    if (!this.window || !this.ready || this.drag || !this.colors.length || this.primary.isDestroyed()) {
      return this.syncFrame();
    }
    this.place(this.placement());
  };

  private readonly receiveDrag = (event: IpcMainEvent, phase: PaletteDrag): void => {
    const win = this.window;
    if (!win || !this.owns(event)) return;
    const point = screen.getCursorScreenPoint();
    if (phase === 'start') {
      const b = win.getBounds();
      this.drag = { origin: point, grip: {
        x: Math.max(0, Math.min(1, (point.x - b.x) / b.width)),
        y: Math.max(0, Math.min(b.height, point.y - b.y)),
      } };
      return;
    }
    const drag = this.drag;
    if (!drag) return;
    if (phase === 'cancel') {
      this.drag = undefined;
      return this.reflow();
    }
    if (phase !== 'move' && phase !== 'end') return;
    if (drag.preview || Math.hypot(point.x - drag.origin.x, point.y - drag.origin.y) >= 5) {
      const display = screen.getDisplayNearestPoint(point);
      const size = freePalette(this.colors.length, display.workArea);
      const bounds = freePalette(this.colors.length, display.workArea, {
        x: point.x - Math.round(size.width * drag.grip.x), y: point.y - drag.grip.y,
      }, true);
      const mini = this.player();
      const target = mini && screen.getDisplayMatching(mini).id === display.id
        ? attachPalette(mini, display.workArea, 'above', bounds, this.side !== 'free') : undefined;
      drag.preview = target ?? { side: 'free', bounds };
      this.place(drag.preview);
    }
    if (phase !== 'end') return;
    this.drag = undefined;
    if (drag.preview) {
      const { side, bounds: { x, y } } = drag.preview;
      this.saved.paletteDock = side;
      if (side === 'free') this.saved.palette = { x, y };
      this.save();
    }
    this.reflow();
  };

  movePlayer(bounds: Rectangle, end: boolean): Rectangle {
    const win = this.window;
    if (!win || !win.isVisible() || this.side !== 'free' || this.drag) return bounds;
    const display = screen.getDisplayMatching(bounds);
    const anchor = win.getBounds();
    const next = screen.getDisplayMatching(anchor).id === display.id
      ? attachPlayer(bounds, anchor, display.workArea, !!this.playerSnap) : undefined;
    this.playerSnap = end ? undefined : next?.side;
    if (end && next) {
      this.saved.paletteDock = next.side;
      this.save();
    }
    return next?.bounds ?? bounds;
  }

  private fail(): void {
    this.release();
    this.setStatus('failed');
  }

  private release(): void {
    this.colors = [];
    this.detachWindow();
  }

  private detachWindow(): void {
    const win = this.window;
    this.window = undefined;
    this.drag = undefined;
    this.playerSnap = undefined;
    this.ready = false;
    this.side = 'free';
    if (win && !win.isDestroyed()) win.destroy();
    this.syncFrame();
  }

  dispose(): void {
    this.release();
    this.frame?.stop();
    ipcMain.removeHandler(copyChannel);
    ipcMain.removeListener(dragChannel, this.receiveDrag);
    screen.removeListener('display-removed', this.reflow);
    screen.removeListener('display-added', this.reflow);
    screen.removeListener('display-metrics-changed', this.reflow);
    this.mini?.removeListener('move', this.reflow);
    this.mini?.removeListener('resize', this.reflow);
    this.mini?.removeListener('hide', this.reflow);
    this.mini?.removeListener('show', this.reflow);
    this.mini?.removeListener('minimize', this.reflow);
    this.mini?.removeListener('restore', this.reflow);
  }
}
