import type { FavoriteMode, UiAppearance, UiState, UserLibrary } from '../shared/contracts.js';
import { changeFavoriteMode } from '../shared/favorites.js';
import { appearanceSnapshot, librarySnapshot, normalizeUiState, parseUiState } from '../shared/ui-state.js';

const storageKey = 'musicop.ios.ui.v1';

export class MobileUiState {
  private state: UiState;
  private fresh = false;

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | undefined) {
    this.state = normalizeUiState(undefined);
    try {
      if (!storage) throw new Error('Storage unavailable');
      const raw = storage.getItem(storageKey);
      if (raw !== null) this.state = parseUiState(raw);
      else this.fresh = true;
    } catch {
      this.state.storageStatus = 'unavailable';
    }
  }

  read(): UiState { return structuredClone(this.state); }

  get newProfile(): boolean { return this.fresh; }
  get favoriteModes(): UiState['favoriteModes'] { return this.state.favoriteModes; }

  saveFavoriteMode(owner: string | null, mode: FavoriteMode): void {
    this.write({ ...this.state, favoriteModes: changeFavoriteMode(this.favoriteModes, owner, mode) });
  }

  saveAppearance(appearance: UiAppearance): void {
    this.write({ ...this.state, appearance: appearanceSnapshot(appearance) });
  }

  saveLibrary(library: UserLibrary): void {
    this.write({ ...this.state, library: librarySnapshot(library) });
  }

  private write(state: UiState): void {
    if (!this.storage || this.state.storageStatus === 'unavailable') throw new Error('Profile is read-only');
    try { this.storage.setItem(storageKey, JSON.stringify(state)); }
    catch { throw new Error('无法保存本机设置，请检查可用空间。'); }
    this.state = state;
    this.fresh = false;
  }
}
