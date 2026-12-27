import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Disposable catalog mappings have their own lifecycle. Never rotate the
// settings/library backup or prevent window close for a cache write.
export function mappingStore(userData: string) {
  const file = path.join(userData, 'kuwo-mappings.json');
  return {
    async read(): Promise<unknown> {
      const info = await stat(file);
      if (!info.isFile() || info.size > 128 * 1024) return undefined;
      return JSON.parse(await readFile(file, 'utf8'));
    },
    async write(value: unknown) {
      const tmp = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
        await rename(tmp, file);
      } finally {
        await rm(tmp, { force: true });
      }
    },
  };
}
