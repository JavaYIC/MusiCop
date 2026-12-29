import { localPath, readJson, saveJson } from './wallpaper-library.js';
import type { DesktopSnapshot, WallpaperChange, WallpaperHost } from './wallpaper-native.js';

export const isScreen = (id: unknown): id is string => typeof id === 'string' && /^[0-9A-F]{24}$/.test(id);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

interface Claim {
  original: string;
  last: string;
  pending?: string;
}
type RecordState = Claim | 'protected';

// The desktop is external mutable state. Persist intents before a write and reconcile with
// the actual per-monitor background afterwards, including on the next run after a crash.
export class WallpaperOwnership {
  private records = new Map<string, RecordState>();
  private stored = '';
  private observed = new Map<string, string>();

  constructor(private readonly file: string, private readonly host: WallpaperHost) {}

  async load(): Promise<void> {
    const state = await readJson(this.file) as Record<string, RecordState> | undefined;
    if (state === undefined) return;
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('Invalid restore record');
    for (const [id, row] of Object.entries(state)) {
      if (!isScreen(id) || (row !== 'protected' && (!localPath(row?.original) || !localPath(row?.last) ||
          (row.pending !== undefined && !localPath(row.pending))))) throw new Error('Invalid restore record');
      this.records.set(id, row);
    }
    this.stored = JSON.stringify(state);
  }

  get pending(): boolean { return this.records.size > 0; }
  state(id: string): 'protected' | 'managed' | undefined {
    const record = this.records.get(id);
    return record === 'protected' ? 'protected' : record ? 'managed' : undefined;
  }

  resume(id: string): void {
    if (this.records.get(id) === 'protected') this.records.delete(id);
    this.observed.delete(id);
  }

  private async save(): Promise<void> {
    const state = Object.fromEntries(this.records);
    const serialized = JSON.stringify(state);
    if (serialized === this.stored || (!this.stored && !this.records.size)) return;
    await saveJson(this.file, state);
    this.stored = serialized;
  }

  private observe(snapshot: DesktopSnapshot, scope: Set<string>, restore: boolean, retainDetached: boolean): void {
    for (const m of snapshot.screens) {
      const row = this.records.get(m.id);
      const active = scope.has(m.id);
      const previous = this.observed.get(m.id);
      if (active) this.observed.set(m.id, m.current);
      else this.observed.delete(m.id);
      if (row === 'protected') {
        if (!active) this.records.delete(m.id);
        continue;
      }
      if (!row) {
        if (active && previous && !same(previous, m.current)) this.records.set(m.id, 'protected');
        continue;
      }
      if (row.pending && same(m.current, row.pending)) row.last = m.current;
      delete row.pending;
      if (!same(row.last, m.current)) {
        if (active) this.records.set(m.id, 'protected');
        else this.records.delete(m.id);
      } else if (same(row.original, m.current) || (!active && !restore)) {
        this.records.delete(m.id);
      }
    }
    // Unplugging a display while the feature is enabled doesn't revoke a manual override.
    if (retainDetached) return;
    // Explicitly disabling the feature releases even disconnected displays.
    for (const [id, row] of this.records) {
      if (!scope.has(id) && (!restore || row === 'protected')) this.records.delete(id);
    }
    for (const id of this.observed.keys()) if (!scope.has(id)) this.observed.delete(id);
  }

  async synchronize(snapshot: DesktopSnapshot, scope: Set<string>, desired: Map<string, string>,
                    restore: boolean, valid: () => boolean, session: 'active' | 'off' | 'exit' = 'off'): Promise<DesktopSnapshot> {
    if (snapshot.blocked) return snapshot;
    this.observe(snapshot, scope, restore, session !== 'off');
    const changes: WallpaperChange[] = [];
    for (const m of snapshot.screens) {
      const record = this.records.get(m.id);
      if (record === 'protected' || !m.available || !localPath(m.current)) continue;
      // Exiting with restore enabled keeps the user's opt-outs for the next launch.
      const target = session !== 'exit' && scope.has(m.id) ? desired.get(m.id) : restore && record?.original;
      if (!target || !localPath(target) || same(target, m.current)) continue;
      this.records.set(m.id, {
        original: record?.original ?? m.current, last: m.current, pending: target,
      });
      changes.push({ id: m.id, expected: m.current, file: target });
    }
    await this.save();
    if (!changes.length || !valid()) return snapshot;
    const after = await this.host.desktop(changes);
    if (!after.blocked) {
      this.observe(after, scope, restore, session !== 'off');
      await this.save();
    }
    return after;
  }
}
