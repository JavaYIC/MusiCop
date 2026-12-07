import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const importedMarker = '.liusheng-profile-imported';
const stateFiles = ['ui-state.json', 'desktop-windows.json'];
const manifestName = /^catalog-[a-z0-9]+(?:[.-][a-z0-9]+)*\.json$/u;

async function isDirectory(folder: string): Promise<boolean> {
  return lstat(folder).then((info) => info.isDirectory(), () => false);
}

async function copyExistingFile(source: string, destination: string): Promise<void> {
  try {
    if (!(await lstat(source)).isFile()) return;
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  } catch {
    // Missing, unreadable, and already-imported files do not prevent other files from migrating.
  }
}

async function importPlugins(source: string, destination: string): Promise<void> {
  if (!(await isDirectory(source))) return;
  const entries = await readdir(source, { withFileTypes: true }).catch(() => []);
  const manifests = entries.filter((entry) => entry.isFile() && manifestName.test(entry.name));
  if (!manifests.length) return;
  await mkdir(destination, { recursive: true });
  if (!(await isDirectory(destination))) return;
  for (const { name } of manifests) {
    await copyExistingFile(path.join(source, name), path.join(destination, name));
  }
}

export async function migrateLegacyProfile(appData: string, userData: string): Promise<void> {
  const defaultProfile = path.join(appData, 'MusiCop');
  if (path.relative(defaultProfile, userData) !== '') return;

  await mkdir(userData, { recursive: true });
  if (!(await isDirectory(userData))) return;
  const marker = path.join(userData, importedMarker);
  if (await lstat(marker).then(() => true, () => false)) return;

  const legacy = path.join(appData, 'LiuSheng');
  const hasLegacy = await isDirectory(legacy);
  if (hasLegacy) {
    for (const name of stateFiles) {
      await copyExistingFile(path.join(legacy, name), path.join(userData, name));
    }
    await importPlugins(path.join(legacy, 'plugins'), path.join(userData, 'plugins')).catch(() => {});
  }

  // Commit before importing the encrypted session so a later logout cannot be undone by migration.
  await writeFile(marker, '', { flag: 'wx' });
  if (hasLegacy) {
    const session = 'netease-session.bin';
    await copyExistingFile(path.join(legacy, session), path.join(userData, session));
  }
}
