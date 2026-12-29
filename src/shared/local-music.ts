import type { Song } from './contracts.js';

export type FolderAction =
  | { type: 'list' | 'refresh' | 'choose' }
  | { type: 'remove'; id: string };

export interface MusicFolder {
  id: string;
  name: string;
  count: number;
  offline: boolean;
  inherited: boolean;
}

export interface LocalCatalog {
  folders: MusicFolder[];
  tracks: { song: Song; folderId: string; format: string }[];
  skipped: number;
  truncated: boolean;
}
