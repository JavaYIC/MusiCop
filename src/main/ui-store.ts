import { randomUUID } from 'node:crypto';
import { constants, readFileSync } from 'node:fs';
import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FavoriteMode, UiAppearance, UiState, UserLibrary } from '../shared/contracts.js';
import { changeFavoriteMode } from '../shared/favorites.js';
import { appearanceSnapshot, librarySnapshot, normalizeUiState, parseUiState } from '../shared/ui-state.js';

function load(file: string): UiState | 'missing' | 'invalid' | 'unreadable' {
  let raw: string;
  try { raw = readFileSync(file, 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'; }
  try { return parseUiState(raw); } catch { return 'invalid'; }
}

export class UiStore {
  private state: UiState;
  private primary: Extract<ReturnType<typeof load>, string> | 'valid';
  private pending = Promise.resolve();
  private writes = 0;

  constructor(private readonly filePath: string) {
    const saved = load(filePath);
    if (typeof saved !== 'string') {
      this.primary = 'valid';
      this.state = saved;
      return;
    }
    this.primary = saved;
    const backup = load(filePath + '.bak');
    if (typeof backup !== 'string') {
      this.state = { ...backup, storageStatus: saved === 'unreadable' ? 'unavailable' : 'recovered' };
    } else {
      this.state = normalizeUiState(undefined);
      if (saved !== 'missing' || backup !== 'missing') this.state.storageStatus = 'unavailable';
    }
  }

  read(): UiState { return this.state; }

  get newProfile(): boolean { return this.primary === 'missing' && !this.state.storageStatus; }
  get favoriteModes(): UiState['favoriteModes'] { return this.state.favoriteModes; }

  async saveFavoriteMode(owner: string | null, mode: FavoriteMode): Promise<void> {
    return this.enqueue({}, { owner, mode });
  }

  get saving(): boolean { return this.writes > 0; }
  async flush(): Promise<void> {
    while (this.writes) await this.pending;
  }

  async saveAppearance(value: UiAppearance): Promise<void> {
    return this.enqueue({ appearance: appearanceSnapshot(value) });
  }

  async saveLibrary(value: UserLibrary): Promise<void> {
    return this.enqueue({ library: librarySnapshot(value) });
  }

  async savePaletteBridge(enabled: boolean): Promise<void> {
    return this.enqueue({ paletteBridge: enabled });
  }

  async savePaletteHud(enabled: boolean): Promise<void> {
    return this.enqueue({ paletteHud: enabled });
  }

  // Compose against the last successful commit, not against a stale IPC snapshot.
  private enqueue(patch: Partial<UiState>, choice?: { owner: string | null; mode: FavoriteMode }): Promise<void> {
    if (this.state.storageStatus === 'unavailable') return Promise.reject(new Error('Profile is read-only'));
    this.writes++;
    const write = this.pending.then(() => this.write({
      appearance: patch.appearance ?? this.state.appearance,
      library: patch.library ?? this.state.library,
      ...(choice ? { favoriteModes: changeFavoriteMode(this.favoriteModes, choice.owner, choice.mode) }
        : this.favoriteModes && { favoriteModes: this.favoriteModes }),
      ...((patch.paletteBridge ?? this.state.paletteBridge) === true && { paletteBridge: true }),
      ...((patch.paletteHud ?? this.state.paletteHud) === true && { paletteHud: true }),
    }));
    this.pending = write.catch(() => {}).finally(() => { this.writes--; });
    return write;
  }

  private async write(state: UiState): Promise<void> {
    const folder = path.dirname(this.filePath);
    const temporary = path.join(folder, '.ui-' + randomUUID() + '.tmp');
    const previous = temporary + '.previous';
    await mkdir(folder, { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
      if (this.primary === 'valid') {
        await copyFile(this.filePath, previous, constants.COPYFILE_EXCL);
        await rename(previous, this.filePath + '.bak');
      } else if (this.primary === 'invalid') {
        // Preserve the original for manual recovery. Never rotate it over a valid backup.
        await copyFile(this.filePath, this.filePath + '.damaged-' + randomUUID(), constants.COPYFILE_EXCL);
      }
      await rename(temporary, this.filePath);
      this.state = state;
      this.primary = 'valid';
    } finally {
      await Promise.allSettled([rm(temporary, { force: true }), rm(previous, { force: true })]);
    }
  }
}
