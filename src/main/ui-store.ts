import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { UiState } from '../shared/contracts.js';
import { normalizeAppearance, normalizeLibrary, normalizeUiState } from '../shared/ui-state.js';

export class UiStore {
  private state: UiState;

  constructor(private readonly filePath: string) {
    let saved: unknown;
    try {
      saved = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch {
      // A new profile starts with empty local collections and the system theme.
    }
    this.state = normalizeUiState(saved);
  }

  read(): UiState {
    return this.state;
  }

  saveAppearance(value: unknown): void {
    this.write({ ...this.state, appearance: normalizeAppearance(value) });
  }

  saveLibrary(value: unknown): void {
    this.write({ ...this.state, library: normalizeLibrary(value) });
  }

  private write(state: UiState): void {
    const folder = path.dirname(this.filePath);
    const temporary = path.join(folder, '.ui-' + randomUUID() + '.tmp');
    mkdirSync(folder, { recursive: true });
    try {
      writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, this.filePath);
      this.state = state;
    } finally {
      try { rmSync(temporary, { force: true }); } catch { /* Keep the previous saved state if writing failed. */ }
    }
  }
}
