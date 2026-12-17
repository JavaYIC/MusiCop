import type { Song } from './contracts.js';

/** The detail endpoint may include some or all tracks and returns IDs in playlist order.
 * Detail batches may omit unavailable IDs or return them in a different order. */
export async function orderedTracks(
  ids: readonly string[],
  included: readonly Song[],
  batchSize: number,
  load: (ids: string[]) => Promise<Song[]>,
): Promise<Song[]> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new RangeError('Invalid track batch size');
  const tracks = new Map(included.map(item => [item.id, item]));
  const order = [...new Set(ids)];
  if (!order.length) return [...tracks.values()];
  const missing = order.filter(id => !tracks.has(id));
  for (let start = 0; start < missing.length; start += batchSize) {
    const batch = missing.slice(start, start + batchSize);
    for (const song of await load(batch)) tracks.set(song.id, song);
  }
  return order.map(id => tracks.get(id)).filter((item): item is Song => Boolean(item));
}
