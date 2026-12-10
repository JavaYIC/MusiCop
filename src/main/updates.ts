import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { UpdateState } from '../shared/contracts.js';

const checkIntervalMs = 30 * 60_000;
const retryMessage = '更新失败，请重试。';

interface Updates {
  status(): UpdateState;
  install(): Promise<UpdateState>;
}

export function createUpdates(onStatus: (state: UpdateState) => void): Updates {
  let state: UpdateState = { kind: 'unavailable' };
  if (!app.isPackaged || (process.platform !== 'win32' && process.platform !== 'darwin') ||
      process.env.PORTABLE_EXECUTABLE_DIR ||
      !existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
    return { status: () => state, install: async () => state };
  }

  const updater = autoUpdater;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;
  updater.logger = null;

  let checking: Promise<void> | undefined;
  let installing: Promise<UpdateState> | undefined;

  function publish(next: UpdateState): void {
    state = next;
    onStatus(next);
  }

  updater.on('download-progress', ({ percent }) => {
    if (state.kind !== 'downloading' || !Number.isFinite(percent)) return;
    const rounded = Math.min(100, Math.max(0, Math.floor(percent)));
    if (rounded !== state.percent) publish({ ...state, percent: rounded });
  });
  updater.on('error', () => {
    if (state.kind === 'downloading') publish({ kind: 'error', version: state.version, message: retryMessage });
  });

  function check(): void {
    if (checking || installing || state.kind === 'downloading') return;
    checking = updater.checkForUpdates()
      .then((result) => {
        if (!result?.isUpdateAvailable) publish({ kind: 'unavailable' });
        else if (state.kind !== 'error' || state.version !== result.updateInfo.version) {
          publish({ kind: 'available', version: result.updateInfo.version });
        }
      })
      .catch(() => {
        // A new repository can have no releases, and an offline check should not interrupt playback.
      })
      .finally(() => { checking = undefined; });
  }

  async function downloadAndRestart(): Promise<UpdateState> {
    await checking;
    if (state.kind !== 'available' && state.kind !== 'error') return state;
    const { version } = state;
    publish({ kind: 'downloading', version, percent: 0 });
    try {
      const files = await updater.downloadUpdate();
      if (!files.length) throw new Error('Update package missing');
      publish({ kind: 'downloading', version, percent: 100 });
      updater.quitAndInstall(true, true);
    } catch {
      if (state.kind !== 'error') publish({ kind: 'error', version, message: retryMessage });
    }
    return state;
  }

  check();
  const timer = setInterval(check, checkIntervalMs);
  timer.unref();
  app.once('will-quit', () => clearInterval(timer));

  return {
    status: () => state,
    install() {
      if (installing) return installing;
      if (state.kind !== 'available' && state.kind !== 'error') return Promise.resolve(state);
      installing = downloadAndRestart().finally(() => { installing = undefined; });
      return installing;
    },
  };
}
