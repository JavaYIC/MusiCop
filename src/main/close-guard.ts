import { app, dialog } from 'electron';
import { activePlayer, type PlayerWindow } from './player-host.js';
import { randomUUID } from 'node:crypto';
import type { Language } from '../shared/contracts.js';
import type { RemoteAudio } from './remote-audio.js';
import { playerUrl } from './player-window.js';

// Renderer queues can still hold a newer snapshot while the main process is
// writing the previous one. Let both queues settle before destroying the page.
export function guardWindowClose(
  window: PlayerWindow, language: () => Language, audio: Pick<RemoteAudio, 'activeDownload'>,
  onQuitChange: (quitting: boolean) => void,
): () => Promise<boolean> {
  const contents = window.webContents;
  let quitting = false;
  let closing = false;
  let approved = false;
  let pending: { id: string; result: Promise<boolean>; finish: (saved: boolean) => void } | undefined;
  const beforeQuit = () => {
    quitting = true;
    onQuitChange(true);
  };
  const cancel = () => {
    closing = quitting = false;
    onQuitChange(false);
  };
  app.on('before-quit', beforeQuit);
  window.once('closed', () => {
    app.removeListener('before-quit', beforeQuit);
    pending?.finish(false);
  });

  function flush(): Promise<boolean> {
    if (pending) return pending.result;
    if (window.isDestroyed() || contents.isDestroyed() || contents.isCrashed() || contents.getURL() !== playerUrl) {
      return Promise.resolve(false);
    }
    const id = randomUUID();
    let resolve!: (saved: boolean) => void;
    const result = new Promise<boolean>(done => { resolve = done; });
    const timeout = setTimeout(() => finish(false), 8_000);
    function finish(saved: boolean): void {
      if (pending?.id !== id) return;
      clearTimeout(timeout);
      pending = undefined;
      resolve(saved);
    }
    pending = { id, result, finish };
    try { contents.send('music:prepare-close', id); }
    catch { finish(false); }
    return result;
  }

  async function finishClose(saved: boolean): Promise<void> {
    if (window.isDestroyed()) return;
    if (!saved) {
      const english = language() === 'en';
      const choice = await dialog.showMessageBox(activePlayer(window), {
        type: 'warning',
        message: english ? 'Some changes may not be saved. Close anyway?' : '部分更改可能尚未保存，仍要关闭吗？',
        buttons: english ? ['Keep open', 'Close anyway'] : ['返回应用', '仍然关闭'],
        defaultId: 0, cancelId: 0,
      }).catch(() => ({ response: 0 }));
      if (choice.response !== 1) return cancel();
    }
    while (audio.activeDownload && !window.isDestroyed()) {
      const transfer = audio.activeDownload;
      const english = language() === 'en';
      const choice = await dialog.showMessageBox(activePlayer(window), {
        type: 'question',
        message: english ? 'A track is downloading. Cancel the download and close?' : '歌曲正在下载，要取消下载并关闭吗？',
        buttons: english ? ['Keep downloading', 'Cancel download and close'] : ['继续下载', '取消下载并关闭'],
        defaultId: 0, cancelId: 0,
      }).catch(() => ({ response: 0 }));
      if (choice.response !== 1) return cancel();
      await transfer.cancel();
    }
    if (window.isDestroyed()) return;
    approved = true;
    if (quitting) app.quit();
    else window.close();
  }

  contents.ipc.on('music:close-ready', (event, id: unknown, saved: unknown) => {
    if (!pending || pending.id !== id || event.senderFrame !== contents.mainFrame ||
        event.senderFrame?.url !== playerUrl) return;
    pending.finish(saved === true);
  });
  window.on('close', event => {
    if (approved || contents.isDestroyed() || contents.isCrashed() || contents.getURL() !== playerUrl) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void flush().then(finishClose);
  });

  // An installer can start before the normal Electron close event. Refuse to
  // hand off to it while data is unsaved or the user is already closing.
  return async () => !closing && await flush() && !closing && !window.isDestroyed();
}
