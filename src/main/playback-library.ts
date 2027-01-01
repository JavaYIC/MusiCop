import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { localFolder } from './lyric-generation/sofa.js';
import { LocalRecordings } from './local-recordings.js';

// Permission to generate lyrics does not grant permission to browse a music
// folder for playback. Only a separate desktop profile setting opts in.
export async function playbackFolder(userData: string): Promise<string | undefined> {
  const file = path.join(userData, 'local-playback.json');
  try {
    const stats = await lstat(file);
    if (!stats.isFile() || stats.size > 8192) return;
    const config = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    if (config?.version !== 1 || typeof config.directory !== 'string') return;
    const root = localFolder(config.directory);
    if (root && root !== path.parse(root).root) return root;
  } catch { /* Unconfigured profiles use the existing online chain. */ }
}

export async function playbackLibrary(userData: string): Promise<LocalRecordings | undefined> {
  const root = await playbackFolder(userData);
  if (!root) return;
  // Move the first module load off the first track's playback deadline.
  void import('music-metadata').catch(() => {});
  const library = new LocalRecordings(() => root);
  void library.warm();
  return library;
}
