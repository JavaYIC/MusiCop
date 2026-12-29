import type { WallpaperSettings, WallpaperCommand } from '../shared/wallpaper.js';
import { localPath } from './wallpaper-library.js';
import { isScreen } from './wallpaper-ownership.js';

export function settingsFrom(raw: unknown): WallpaperSettings {
  const base: WallpaperSettings = {
    enabled: false, target: 'primary', match: 'palette', restore: true, restoreExit: false, monitors: {},
  };
  if (raw === undefined) return base;
  const data = raw as WallpaperSettings;
  if (!data || typeof data.enabled !== 'boolean' || typeof data.restore !== 'boolean' ||
      !['primary', 'all', 'selected'].includes(data.target) || !['palette', 'dominant'].includes(data.match) ||
      (data.folder !== undefined && !localPath(data.folder)) || !data.monitors ||
      typeof data.monitors !== 'object' || Array.isArray(data.monitors)) throw new Error('Invalid wallpaper settings');
  for (const [id, monitor] of Object.entries(data.monitors)) {
    if (!isScreen(id) || typeof monitor?.selected !== 'boolean' ||
        (monitor.folder !== undefined && !localPath(monitor.folder))) throw new Error('Invalid display settings');
    base.monitors[id] = { selected: monitor.selected, folder: monitor.folder };
  }
  return {
    ...base, enabled: data.enabled, target: data.target, match: data.match, restore: data.restore,
    restoreExit: data.restoreExit === true, folder: data.folder,
  };
}

// Only the trusted folder chooser supplies a path. The renderer can pass a known display ID.
export function editSettings(current: WallpaperSettings, cmd: WallpaperCommand, folder?: string): WallpaperSettings {
  const next = structuredClone(current);
  switch (cmd.action) {
    case 'enable':
    case 'restore':
    case 'restoreExit':
      if (typeof cmd.value !== 'boolean') break;
      if (cmd.action === 'enable') next.enabled = cmd.value;
      else next[cmd.action] = cmd.value;
      return next;
    case 'target':
      if (!['primary', 'all', 'selected'].includes(cmd.value)) break;
      next.target = cmd.value;
      return next;
    case 'match':
      if (!['palette', 'dominant'].includes(cmd.value)) break;
      next.match = cmd.value;
      return next;
    case 'select':
      if (!isScreen(cmd.id) || typeof cmd.value !== 'boolean') break;
      next.monitors[cmd.id] = { ...next.monitors[cmd.id], selected: cmd.value };
      return next;
    case 'choose':
    case 'clear': {
      if (cmd.action === 'choose' && !localPath(folder)) break;
      const value = cmd.action === 'choose' ? folder : undefined;
      if (cmd.id === undefined) next.folder = value;
      else if (isScreen(cmd.id)) {
        next.monitors[cmd.id] = { selected: next.monitors[cmd.id]?.selected ?? false, folder: value };
      } else break;
      return next;
    }
  }
  throw new Error('Invalid wallpaper operation');
}
