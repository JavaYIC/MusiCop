import { playlistPreviewSize, type Song } from './contracts.js';

/** Some clients return an entire playlist even for a preview. Only normalize
 * the requested tracks, leaving missing IDs for orderedTracks to resolve. */
export function playlistPreviewRows(
  trackIds: readonly unknown[],
  tracks: readonly unknown[],
  idOf: (row: unknown) => string | undefined,
  parse: (row: unknown) => Song | undefined,
) {
  const order = new Set<string>();
  for (const row of trackIds) {
    const id = idOf(row);
    if (id) order.add(id);
    if (order.size === playlistPreviewSize) break;
  }
  const included = new Map<string, Song>();
  for (const row of tracks) {
    const id = idOf(row);
    if (!id || (order.size && !order.has(id)) || included.has(id)) continue;
    const item = parse(row);
    if (item) included.set(id, item);
    if (included.size === (order.size || playlistPreviewSize)) break;
  }
  return { ids: [...order], included: [...included.values()] };
}
