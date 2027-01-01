import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { StreamResult, StreamRetry } from '../shared/contracts.js';
import { playbackMessages } from '../shared/playback.js';
import type { SourceNote } from '../shared/source-diagnostics.js';

const reasons = ['preview', 'unavailable', 'network', 'blocked', 'rate-limit', 'media', 'resolver'] as const;
type Reason = typeof reasons[number];
type Case = { id: string; reason: Reason; count: number; diagnostics: SourceNote[] };
const sources = new Set(['gd', 'fish', 'lx', 'kuwo', 'kuwoDirect']);
const issues = new Set(['no-match', 'no-audio', 'identity', 'blocked', 'short-media', 'invalid-media',
  'network', 'timeout', 'cooldown', 'rate-limit', 'request-limit']);
const limit = 100;

function sanitize(input: Partial<Case>): Case | undefined {
  if (typeof input?.id !== 'string' || !/^[1-9]\d{0,19}$/.test(input.id) || !input.reason ||
      !reasons.includes(input.reason) || !Number.isSafeInteger(input.count) || !input.count || input.count < 1) return;
  const diagnostics: SourceNote[] = [];
  if (Array.isArray(input.diagnostics)) for (const note of input.diagnostics) {
    if (sources.has(note?.source) && issues.has(note?.issue)) diagnostics.push({ source: note.source, issue: note.issue });
    if (diagnostics.length === 20) break;
  }
  return { id: input.id, count: input.count, reason: input.reason, diagnostics };
}

export async function readPlaybackCases(file: string): Promise<Case[]> {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > 256 * 1024) throw new Error('Invalid playback cases');
  const data = JSON.parse(await readFile(file, 'utf8'));
  if (data?.version !== 1 || !Array.isArray(data.cases)) throw new Error('Invalid playback cases');
  return data.cases.slice(-limit).map(sanitize).filter(Boolean);
}

// Local regression input, separate from the library, account and media cache.
// Store only terminal failures. A successful fallback or a cancelled selection
// must not turn into a failure, even when a provider finishes late.
export class PlaybackFailures {
  private readonly file: string;
  private pending?: Promise<void>;
  private cases?: Case[];

  constructor(userData: string) {
    this.file = path.join(userData, 'playback-failures.json');
  }

  get saving() { return !!this.pending; }
  flush() { return this.pending; }

  result(id: string, retry: StreamRetry, result: StreamResult) {
    if (result.ok) return;
    const reason = retry.length ? 'media' : result.message === playbackMessages.network ? 'network'
      : result.message === playbackMessages.accountPreview || result.message === playbackMessages.guestPreview ||
        result.code === 'LOGIN_REQUIRED_FOR_FULL_STREAM' ? 'preview' : 'unavailable';
    this.record(id, reason, result.diagnostics);
  }

  record(id: string, reason: Reason, diagnostics?: SourceNote[]) {
    const item = sanitize({ id, reason, count: 1, diagnostics });
    if (!item) return;
    const write = (this.pending ?? Promise.resolve()).then(() => this.save(item)).catch(() => {
      // A read-only or corrupt profile must not interfere with playback.
    });
    this.pending = write;
    void write.then(() => { if (this.pending === write) this.pending = undefined; });
  }

  private async save(item: Case) {
    this.cases ??= await readPlaybackCases(this.file).catch(error => {
      if (error?.code === 'ENOENT') return [];
      throw error;
    });
    const previous = this.cases.find(entry => entry.id === item.id);
    item.count = Math.min(999999, (previous?.count ?? 0) + 1);
    this.cases = [...this.cases.filter(entry => entry.id !== item.id), item].slice(-limit);
    const tmp = this.file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, cases: this.cases }), { flag: 'wx', mode: 0o600 });
      await rename(tmp, this.file);
    } finally {
      await rm(tmp, { force: true });
    }
  }
}
