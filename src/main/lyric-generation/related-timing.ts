import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import type { GenerationInput } from '../../shared/lyric-generation.js';
import { readLrc } from '../../shared/lyrics.js';
import { attachTiming, maxLineWords, maxWords, type WordLine } from '../../shared/timed-lyrics.js';
import { localFolder } from './sofa.js';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Read a single known result, never enumerate a neighbouring profile, execute
// its code or follow paths from the JSON. Only the configured engine supplies
// the location. The optional recording is a verified main-process library file.
export async function relatedTiming(
  engine: string, input: GenerationInput, recording?: string,
): Promise<WordLine[] | undefined> {
  const alias = recording ? 'file:' + path.resolve(recording).toLowerCase()
    : input.source === 'netease' && /^[1-9]\d{0,18}$/.test(input.id) ? 'song:netease:' + input.id : '';
  if (!alias || path.basename(engine).toLowerCase() !== 'sofa' || localFolder(engine) !== engine) return;
  let root = path.dirname(engine);
  for (const name of ['data', 'ai-lyrics', 'results']) {
    root = path.join(root, name);
    if (localFolder(root) !== root) return;
  }
  const file = path.join(root, createHash('sha256').update(alias).digest('hex') + '.json');
  try {
    const before = await lstat(file);
    if (!before.isFile() || before.nlink !== 1 || before.size > 4_000_000) return;
    const handle = await open(file, 'r');
    try {
      const info = await handle.stat();
      if (info.dev !== before.dev || info.ino !== before.ino || info.size !== before.size || info.nlink !== 1) return;
      const data = object(JSON.parse(await handle.readFile('utf8')));
      if (data.revision !== 'musio-ai-lyrics-v1' || !Array.isArray(data.aliases) || !data.aliases.includes(alias)) return;
      return compatibleLines(object(data.lyric), input);
    } finally { await handle.close(); }
  } catch { return; }
}

function compatibleLines(lyric: Record<string, unknown>, input: GenerationInput): WordLine[] | undefined {
  const rows = lyric.lrcArray;
  if (!object(lyric.aiGenerated).engine || lyric.hasWordByWord !== true || !Array.isArray(rows) ||
      !rows.length || rows.length > 2048) return;
  const lines: WordLine[] = [];
  let count = 0, cursor = -1;
  for (const row of rows) {
    const { words, text } = object(row);
    if (!Array.isArray(words) || !words.length || words.length > maxLineWords ||
        typeof text !== 'string' || text.length > 2048 || (count += words.length) > maxWords) return;
    const cues: WordLine['words'] = [];
    for (const entry of words) {
      const { text, startTime, duration } = object(entry);
      if (typeof text !== 'string' || !text || /[\r\n\0]|\(\d+,\d+,\d+\)/u.test(text) ||
          typeof startTime !== 'number' || !Number.isSafeInteger(startTime) || startTime < 0 || startTime < cursor ||
          typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration <= 0 ||
          startTime + duration > input.durationMs + 1000) return;
      cues.push({ text, startTime, duration });
      cursor = startTime;
    }
    const body = cues.map(cue => cue.text).join('').trim();
    if (!body || body !== text.trim()) return;
    lines.push({ text: body, time: cues[0].startTime / 1000, words: cues });
  }
  // A repeated chorus or a single shared line cannot validate a different edit.
  const primary = readLrc(input.primary).timed.filter(line => line.text.trim());
  const matched = attachTiming(primary, lines).filter(line => line.words.length).length;
  if (matched >= Math.ceil(lines.length * 0.85) && matched >= Math.ceil(primary.length * 0.65)) return lines;
}
