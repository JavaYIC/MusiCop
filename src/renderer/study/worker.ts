import { annotateLyrics, parseReview, type StudyRequest, type StudyResponse } from './engine/index.js';
import type { OfflineLexicon } from '../../shared/study/studyOfflineGloss.js';

// The compressed index expands into hundreds of thousands of entries. Keep
// parsing, morphology and alignment away from Electron's playback and UI loops.
async function loadDictionary(): Promise<OfflineLexicon> {
  const response = await fetch('./study-lexicon.json.gz');
  if (!response.ok) throw new Error('Missing study dictionary');
  const bytes = new Uint8Array(await response.arrayBuffer());
  const stream = new Blob([bytes]).stream();
  // Some local WebViews transparently decode content served with Content-Encoding.
  const plain = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? stream.pipeThrough(new DecompressionStream('gzip')) : stream;
  const data = await new Response(plain).json() as OfflineLexicon;
  if (data.version !== 1 || !Array.isArray(data.entries) || !data.forms) throw new Error('Invalid study dictionary');
  return data;
}

async function getReview(songId: string) {
  if (location.protocol !== 'app:' || !/^[1-9]\d{0,18}$/.test(songId)) return;
  try {
    const response = await fetch('./study-glosses/' + songId + '.json', { cache: 'no-store' });
    if (response.ok) return parseReview(await response.json(), songId);
  } catch {
    // Optional local corrections. Generic annotations work without this file.
  }
}

const dictionary = loadDictionary();
let newest = 0;
self.onmessage = async (event: MessageEvent<StudyRequest>) => {
  const { id, lines, songId } = event.data;
  newest = id;
  const result: StudyResponse = { id };
  try {
    const [lexicon, reviewed] = await Promise.all([dictionary, getReview(songId)]);
    if (newest !== id) return;
    result.rows = annotateLyrics(lines, lexicon, reviewed);
  } catch {
    // Reply without annotations; the caller keeps the existing timed text.
  }
  self.postMessage(result);
};
