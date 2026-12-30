import { BaseWindow, View, WebContentsView, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron';

export type PlayerWindow = WindowsPlayer | BrowserWindow;

/** The session, preload, IPC sender and media element always belong to one view.
 * Windows' native resize frame extends past the content on three sides. Keep it
 * on the normal window only, and give the mini its own edge-to-edge host. */
export class WindowsPlayer extends BaseWindow {
  private readonly page: WebContentsView;
  readonly webContents;
  private mini?: BaseWindow;
  private current: BaseWindow = this;

  constructor(private readonly options: BrowserWindowConstructorOptions) {
    const { webPreferences, ...frame } = options;
    super(frame);
    this.page = new WebContentsView({ webPreferences });
    this.webContents = this.page.webContents;
    this.setContentView(this.page);
    this.once('closed', () => {
      if (this.mini && !this.mini.isDestroyed()) this.mini.destroy();
      // Unlike BrowserWindow, BaseWindow doesn't own the WebContents lifetime.
      if (!this.webContents.isDestroyed()) this.webContents.close();
    });
  }

  get active(): BaseWindow { return this.current; }

  miniWindow(): BaseWindow {
    if (this.mini && !this.mini.isDestroyed()) return this.mini;
    const { icon, title, backgroundColor } = this.options;
    const mini = new BaseWindow({
      title, icon, backgroundColor, show: false, autoHideMenuBar: true,
      frame: false, thickFrame: false, hasShadow: false, backgroundMaterial: 'none',
      maximizable: false, fullscreenable: false,
    });
    // Alt+F4 and app.quit must go through the same save/download guard as
    // the main window. Keep this host alive if the user cancels the close.
    mini.on('close', event => {
      if (this.isDestroyed()) return;
      event.preventDefault();
      this.close();
    });
    this.mini = mini;
    return mini;
  }

  present(target: BaseWindow): void {
    const previous = this.current;
    if (target === previous) return;
    const focused = previous.isFocused();
    previous.setContentView(new View());
    target.setContentView(this.page);
    this.current = target;
    previous.hide();
    // Activating a new HWND with show() gives the first button keyboard
    // focus, pinning the hover controls even after a pointer-only switch.
    target.showInactive();
    if (focused) {
      target.focus();
      this.webContents.focus();
    }
  }
}

export function activePlayer(player: PlayerWindow): BaseWindow {
  return player instanceof WindowsPlayer ? player.active : player;
}
