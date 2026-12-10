import type { UiAppearance, UiState, UserLibrary } from '../shared/contracts.js';
import { normalizeAppearance, normalizeLibrary, normalizeUiState } from '../shared/ui-state.js';

const storageKey = 'musicop.ios.ui.v1';

export class MobileUiState {
  private state: UiState;

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | undefined) {
    let saved: unknown;
    try { saved = JSON.parse(storage?.getItem(storageKey) || '{}'); } catch { /* Start with defaults. */ }
    this.state = normalizeUiState(saved);
  }

  read(): UiState { return structuredClone(this.state); }

  saveAppearance(appearance: UiAppearance): void {
    this.write({ ...this.state, appearance: normalizeAppearance(appearance) });
  }

  saveLibrary(library: UserLibrary): void {
    this.write({ ...this.state, library: normalizeLibrary(library) });
  }

  private write(state: UiState): void {
    try { this.storage?.setItem(storageKey, JSON.stringify(state)); }
    catch { throw new Error('无法保存本机设置，请检查可用空间。'); }
    this.state = state;
  }
}
