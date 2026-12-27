import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import type { OfflineLexicon } from '../../shared/study/studyOfflineGloss.js';
import { studyRomaji } from '../../shared/study/studyRomaji.js';

export interface ReadingRequest {
  text: string;
  pronunciation: string;
}

// Reuse the study dictionary off the playback thread, once per generation.
// Unavailable dictionaries still allow unambiguous kana readings.
let dictionary: OfflineLexicon | undefined;
try {
  const file = path.join(__dirname, '../../renderer/study-lexicon.json.gz');
  dictionary = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
} catch { /* Optional resource. */ }

const requests: ReadingRequest[] = workerData;
parentPort!.postMessage(requests.map(({ text, pronunciation }) => {
  const [units] = studyRomaji([{ text }], pronunciation, dictionary);
  if (units.some(unit => !unit.romaji || Array.from(unit.text).length !== 1) ||
      units.map(unit => unit.text).join('') !== text ||
      units.map(unit => unit.romaji).join('') !== pronunciation) return [];
  return units.map(unit => unit.romaji.length);
}));
