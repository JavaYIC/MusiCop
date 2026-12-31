import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { lstat, mkdir, opendir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SongSource } from '../shared/contracts.js';
import { generationAudioExtensions, type GenerationInput, type GenerationStatus } from '../shared/lyric-generation.js';
import { readLrc } from '../shared/lyrics.js';
import { attachTiming, readYrc, type WordLine } from '../shared/timed-lyrics.js';
import { generationLines } from './lyric-generation/japanese.js';
import { relatedTiming } from './lyric-generation/related-timing.js';
import { localFolder, matchesDuration, resolveEngine, runSofa, validAudioFile } from './lyric-generation/sofa.js';

type Failure = NonNullable<GenerationStatus['error']>;
type Job = Omit<GenerationStatus, 'configured' | 'libraryConfigured'>;
type Settings = { directory?: string; library?: string };

function validTrack(source: SongSource, id: string, primary: string): boolean {
  return ['demo', 'netease', 'plugin', 'local'].includes(source) && typeof id === 'string' &&
    id.length > 0 && id.length <= 256 && !/[\u0000-\u001f]/.test(id) &&
    typeof primary === 'string' && primary.length > 0 && primary.length <= 120_000;
}

export function validGenerationInput(value: GenerationInput): boolean {
  if (!value || !validTrack(value.source, value.id, value.primary) ||
      typeof value.title !== 'string' || !value.title.trim() || value.title.length > 512 ||
      typeof value.artist !== 'string' || value.artist.length > 512 ||
      !Number.isFinite(value.durationMs) || value.durationMs <= 0 || value.durationMs > 1_800_000) return false;
  try {
    const lines = readLrc(value.primary).timed;
    return lines.length <= 2048 && lines.some(row => row.text.trim() && row.time * 1000 < value.durationMs);
  } catch { return false; }
}

async function save(file: string, contents: string, signal?: AbortSignal) {
  const temp = file + '.' + randomUUID() + '.tmp';
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(temp, contents, { flag: 'wx', mode: 0o600, flush: true });
    signal?.throwIfAborted();
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

function settings(file: string): Settings {
  try {
    const info = lstatSync(file);
    if (info.isFile() && info.size <= 16_384) {
      const value = JSON.parse(readFileSync(file, 'utf8'));
      return { directory: localFolder(value.directory), library: localFolder(value.library) };
    }
  } catch { /* No runtime configured yet. */ }
  return {};
}

// Keep the generated file independent of audio paths and reject partial or
// unrelated timelines. Consumers use exactly the same YRC reader as native lyrics.
function timeline(lines: WordLine[], input: GenerationInput): string {
  const result = lines.map(line => {
    const first = line.words[0].startTime;
    const last = line.words.at(-1)!;
    const end = last.startTime + last.duration;
    if (end > input.durationMs + 3000) throw new Error('Invalid track length');
    const cues = line.words.map(word => {
      if (!Number.isSafeInteger(word.startTime) || !Number.isSafeInteger(word.duration)) {
        throw new Error('Invalid cue');
      }
      return '(' + word.startTime + ',' + word.duration + ',0)' + word.text;
    });
    return '[' + first + ',' + (end - first) + ']' + cues.join('');
  }).join('\n');
  const parsed = readYrc(result);
  if (parsed.length !== lines.length || parsed.some((line, i) => line.text !== lines[i].text.trim()) ||
      !attachTiming(readLrc(input.primary).timed, parsed).some(row => row.words.length > 0)) {
    throw new Error('Mismatched lyrics');
  }
  return result;
}

function nameKey(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export class LyricGeneration {
  private readonly configFile: string;
  private options: Settings;
  private job: Job = { state: 'idle' };
  private active?: AbortController;
  private pending = Promise.resolve();
  private configuring = false;
  private closing = false;

  constructor(private readonly userData: string) {
    this.configFile = path.join(userData, 'sofa.json');
    this.options = settings(this.configFile);
    if (this.options.directory && !resolveEngine(this.options.directory)) this.options.directory = undefined;
  }

  status(): GenerationStatus {
    return { configured: !!this.options.directory, libraryConfigured: !!this.options.library, ...this.job };
  }

  get busy(): boolean { return !!this.active; }

  private failure(error: Failure): GenerationStatus {
    return { configured: !!this.options.directory, libraryConfigured: !!this.options.library, state: 'failed', error };
  }

  configure(directory: string): Promise<GenerationStatus> {
    return this.change('directory', resolveEngine(directory)?.root);
  }

  configureLibrary(directory: string): Promise<GenerationStatus> {
    return this.change('library', localFolder(directory));
  }

  private async change(key: keyof Settings, folder?: string): Promise<GenerationStatus> {
    if (this.active || this.configuring || this.closing) return this.failure('busy');
    if (!folder) return this.failure(key === 'directory' ? 'runtime' : 'audio');
    this.configuring = true;
    try {
      const next = { ...this.options, [key]: folder };
      await save(this.configFile, JSON.stringify(next));
      this.options = next;
      this.job = { state: 'idle' };
      return this.status();
    } catch { return this.failure('runtime'); }
    finally { this.configuring = false; }
  }

  // Search only the chosen folder. Compare directory entries rather than resolving
  // untrusted song metadata into a path. Two possible recordings means no match.
  async findLocal(input: GenerationInput): Promise<string | undefined> {
    const { library, directory } = this.options;
    if (!library || !directory || this.closing || !validGenerationInput(input) || localFolder(library) !== library) return;
    const engine = resolveEngine(directory);
    if (!engine) return;
    const names = new Set([nameKey(input.title)]);
    if (input.artist.trim()) names.add(nameKey(input.artist + ' - ' + input.title));
    if (input.source === 'netease' && /^\d+$/.test(input.id)) names.add(input.id);
    let found: string | undefined;
    try {
      for await (const entry of await opendir(library)) {
        if (!entry.isFile()) continue;
        const extension = path.extname(entry.name);
        if (!generationAudioExtensions.includes(extension.slice(1).toLowerCase()) ||
            !names.has(nameKey(path.basename(entry.name, extension)))) continue;
        if (found) return;
        found = path.join(library, entry.name);
      }
      if (found && !this.closing && await validAudioFile(found) &&
          await matchesDuration(engine, found, input.durationMs, AbortSignal.timeout(15_000))) return found;
    } catch { /* Inaccessible library or unreadable audio: skip automatic generation. */ }
  }

  private resultFile(source: SongSource, id: string, primary: string): string {
    const digest = createHash('sha256').update(JSON.stringify([source, id, primary])).digest('hex');
    return path.join(this.userData, 'sofa-lyrics', digest + '.yrc');
  }

  async lookup(source: SongSource, id: string, primary: string): Promise<string | undefined> {
    if (!validTrack(source, id, primary)) return;
    const file = this.resultFile(source, id, primary);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > 4_000_000) return;
      const raw = await readFile(file, 'utf8');
      const lines = readYrc(raw);
      if (lines.length && lines.length === raw.split('\n').length) return raw;
    } catch { /* Missing and unreadable entries fall back to original lyrics. */ }
  }

  // A result found alongside the chosen engine is imported only on an explicit
  // generation request. Ordinary lyric lookups stay inside our own profile.
  private async reuse(input: GenerationInput, signal: AbortSignal, recording?: string): Promise<boolean> {
    if (!this.options.directory) return false;
    const lines = await relatedTiming(this.options.directory, input, recording);
    signal.throwIfAborted();
    if (!lines) return false;
    let words: string;
    try { words = timeline(lines, input); } catch { return false; }
    await save(this.resultFile(input.source, input.id, input.primary), words, signal);
    return true;
  }

  async start(input: GenerationInput, audioPath?: string): Promise<GenerationStatus> {
    if (this.active || this.configuring || this.closing) return this.failure('busy');
    if (!validGenerationInput(input)) return this.failure('input');
    const engine = this.options.directory && resolveEngine(this.options.directory);
    if (!engine) return this.failure('runtime');
    const controller = this.active = new AbortController();
    const { signal } = controller;
    const { source, id, primary } = input;
    this.job = { state: 'running', source, id, phase: 'locating' };
    this.pending = (async () => {
      let error: Failure = 'audio';
      try {
        if (!audioPath && await this.reuse(input, signal)) {
          if (!signal.aborted) this.job = { state: 'completed', source, id, method: 'import' };
          return;
        }
        if (!audioPath || !(await validAudioFile(audioPath)) ||
            !(await matchesDuration(engine, audioPath, input.durationMs, signal))) throw new Error('Audio unavailable');
        signal.throwIfAborted();
        error = 'pipeline';
        const raw = await runSofa(engine, input, audioPath, signal, phase => {
          if (!signal.aborted) this.job.phase = phase;
        });
        signal.throwIfAborted();
        error = 'result';
        const yrc = timeline(await generationLines(raw, signal), input);
        await save(this.resultFile(source, id, primary), yrc, signal);
        if (!signal.aborted) this.job = { state: 'completed', source, id };
      } catch {
        if (!signal.aborted) this.job = { state: 'failed', source, id, error };
      } finally {
        this.active = undefined;
      }
    })();
    return this.status();
  }

  cancel(): GenerationStatus {
    if (this.active) {
      this.active.abort();
      this.job = { state: 'cancelled', source: this.job.source, id: this.job.id };
    }
    return this.status();
  }

  async cancelAndWait(): Promise<void> {
    this.cancel();
    await this.pending;
  }

  dispose() {
    this.closing = true;
    this.cancel();
  }
}
