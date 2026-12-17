import type { AppUpdater } from 'electron-updater';
import type { UpdateState } from '../shared/contracts.js';

const retryMessage = '更新失败，请重试。';
const unsavedMessage = '请先保存本机更改，再重试升级。';

export type PrepareRestart = () => Promise<boolean | 'download-active'>;

export interface Updates {
  status(): UpdateState;
  install(): Promise<UpdateState>;
}

export function updateSession(
  updater: Pick<AppUpdater, 'on' | 'checkForUpdates' | 'downloadUpdate' | 'quitAndInstall'>,
  onStatus: (state: UpdateState) => void,
  prepareRestart: PrepareRestart,
): Updates & { check(): Promise<void> } {
  let state: UpdateState = { kind: 'unavailable' };
  let checking: Promise<void> | undefined;
  let installing: Promise<UpdateState> | undefined;

  function publish(next: UpdateState): void {
    state = next;
    onStatus(next);
  }

  updater.on('download-progress', ({ percent }) => {
    if (state.kind !== 'downloading' || !Number.isFinite(percent)) return;
    const rounded = Math.max(state.percent, Math.min(99, Math.floor(percent)));
    if (rounded !== state.percent) publish({ ...state, percent: rounded });
  });
  updater.on('error', () => {
    if (state.kind === 'downloading') publish({ kind: 'error', version: state.version, message: retryMessage });
  });

  function check(): Promise<void> {
    if (checking) return checking;
    if (installing || state.kind === 'downloading') return Promise.resolve();
    checking = Promise.resolve().then(() => updater.checkForUpdates())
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
    return checking;
  }

  function downloading(): boolean { return state.kind === 'downloading'; }

  async function downloadAndRestart(version: string): Promise<UpdateState> {
    await checking;
    // A background check may have replaced the version the user clicked.
    if ((state.kind !== 'available' && state.kind !== 'error') || state.version !== version) return state;
    publish({ kind: 'downloading', version, percent: 0 });
    try {
      const files = await updater.downloadUpdate();
      if (!files.length) throw new Error('Update package missing');
      if (!downloading()) return state;
      const ready = await prepareRestart();
      if (!downloading()) return state;
      if (ready !== true) {
        const message = ready === 'download-active' ? '请等歌曲下载完成后再重试升级。' : unsavedMessage;
        publish({ kind: 'error', version, message });
        return state;
      }
      publish({ kind: 'downloading', version, percent: 100 });
      updater.quitAndInstall(true, true);
    } catch {
      if (downloading()) publish({ kind: 'error', version, message: retryMessage });
    }
    return state;
  }

  return {
    check,
    status: () => state,
    install() {
      if (installing) return installing;
      if (state.kind !== 'available' && state.kind !== 'error') return Promise.resolve(state);
      installing = downloadAndRestart(state.version).finally(() => { installing = undefined; });
      return installing;
    },
  };
}
