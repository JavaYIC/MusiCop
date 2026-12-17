import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { UpdateState } from '../shared/contracts.js';
import { updateSession, type PrepareRestart, type Updates } from './update-session.js';

const checkIntervalMs = 30 * 60_000;

export function createUpdates(
  onStatus: (state: UpdateState) => void, prepareRestart: PrepareRestart,
): Updates {
  const state: UpdateState = { kind: 'unavailable' };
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

  const updates = updateSession(updater, onStatus, prepareRestart);
  void updates.check();
  const timer = setInterval(updates.check, checkIntervalMs);
  timer.unref();
  app.once('will-quit', () => clearInterval(timer));
  return updates;
}
