import type { ReportIssue } from '../shared/source-diagnostics.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInfo, Song } from '../shared/contracts.js';
import { lxLimits } from './lx-budget.js';
import { PluginError } from './plugins.js';
import { anonymousUrl } from './lx-http.js';

const maxBytes = 2 * 1024 * 1024;
const invalidFile = 'LX 音源应为不超过 2 MB 的 UTF-8 脚本。';
const invalidMetadata = 'LX 音源缺少有效的 @name 或 @version。';

export interface LxScript {
  info: PluginInfo;
  source: string;
}
export interface LxRuntime {
  run(script: LxScript, signal: AbortSignal, song?: Song, report?: ReportIssue): Promise<string | undefined>;
}

async function readText(file: string, limit: number): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit || !stat.size) throw new PluginError(invalidFile);
    const bytes = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < bytes.length) {
      const { bytesRead } = await handle.read(bytes, n, bytes.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n !== stat.size) throw new PluginError(invalidFile);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n));
  } finally {
    await handle.close();
  }
}

function scriptOf(source: string, enabled: boolean): LxScript {
  if (typeof source !== 'string' || Buffer.byteLength(source) > maxBytes || source.includes('\0')) {
    throw new PluginError(invalidFile);
  }
  const header = /^\s*\/\*\*?([\s\S]*?)\*\//u.exec(source.slice(0, 8192))?.[1] ?? '';
  const name = /^[ \t*]*@name[ \t]+(.+)$/mu.exec(header)?.[1].trim().normalize('NFKC');
  const version = /^[ \t*]*@version[ \t]+(.+)$/mu.exec(header)?.[1].trim() ?? '0.0.0';
  if (!name || name.length > 80 || /[\p{Cc}\p{Cf}]/u.test(name) ||
      !/^[\w.+-]{1,40}$/.test(version)) throw new PluginError(invalidMetadata);
  // The colon keeps LX IDs separate from every possible v1 JSON manifest ID.
  const id = 'lx:' + createHash('sha256').update(name).digest('hex').slice(0, 32);
  return { info: { id, name, version, enabled, type: 'lx', trackCount: 0 }, source };
}

export class LxPlugins {
  private readonly installed = new Map<string, LxScript>();
  private readonly active = new Map<string, AbortController>();
  private writes = Promise.resolve();

  constructor(private readonly directory: string, private readonly runtime: LxRuntime,
    private readonly revoke: (id: string) => void) {}

  async load(): Promise<void> {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !/^lx-[a-f0-9]{32}\.json$/.test(entry.name)) continue;
      try {
        const value = JSON.parse(await readText(join(this.directory, entry.name), maxBytes * 6 + 1024));
        if (value.format !== 1 || typeof value.enabled !== 'boolean') continue;
        const script = scriptOf(value.source, value.enabled);
        if (entry.name === this.fileName(script.info.id)) this.installed.set(script.info.id, script);
      } catch {
        // Broken entries cannot prevent startup or activate another script.
      }
    }
  }

  list(): PluginInfo[] {
    return Array.from(this.installed.values(), ({ info }) => ({ ...info }));
  }

  available(): boolean {
    return [...this.installed.values()].some(entry => entry.info.enabled);
  }

  async install(file: string, confirm: (next: PluginInfo, previous?: PluginInfo) => Promise<boolean>) {
    const source = await readText(file, maxBytes).catch(() => { throw new PluginError(invalidFile); });
    const script = scriptOf(source, true);
    return this.write(async () => {
      const previous = this.installed.get(script.info.id);
      if (!await confirm(script.info, previous?.info)) return null;
      // Import is local. No outbound requests, even during initialization.
      const ok = await this.runtime.run(script, AbortSignal.timeout(4000)).catch(() => undefined);
      if (ok !== 'ready') throw new PluginError('此脚本未能在隔离环境中初始化支持的 musicUrl 音源。');
      await this.save(script);
      return { ...script.info };
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<boolean> {
    return this.write(async () => {
      const script = this.installed.get(id);
      if (!script || typeof enabled !== 'boolean') return false;
      if (script.info.enabled !== enabled) await this.save({ ...script, info: { ...script.info, enabled } });
      return true;
    });
  }

  uninstall(id: string): Promise<boolean> {
    return this.write(async () => {
      if (!this.installed.has(id)) return false;
      try {
        await rm(join(this.directory, this.fileName(id)), { force: true });
      } catch {
        throw new PluginError('无法移除 LX 音源，请检查本地存储后重试。');
      }
      this.installed.delete(id);
      this.cancel(id);
      return true;
    });
  }

  async resolve(song: Song, signal: AbortSignal, report?: ReportIssue) {
    if (song.source !== 'netease' || !/^[1-9]\d{0,19}$/.test(song.id) || !(song.durationMs > 0)) return;
    const budget = AbortSignal.any([signal, AbortSignal.timeout(lxLimits.chainMs)]);
    for (const script of [...this.installed.values()]) {
      if (budget.aborted) return;
      const { id, name, enabled } = script.info;
      if (!enabled || this.installed.get(id) !== script) continue;
      const scope = this.active.get(id) ?? new AbortController();
      this.active.set(id, scope);
      const cancel = AbortSignal.any([budget, scope.signal, AbortSignal.timeout(lxLimits.lookupMs)]);
      const result = await this.runtime.run(script, cancel, song, report).catch(() => undefined);
      if (cancel.aborted && !signal.aborted && !scope.signal.aborted) report?.('timeout');
      const url = anonymousUrl(result);
      if (url && !cancel.aborted && this.installed.get(id) === script) {
        return { url, pluginId: id, providerName: name + ' · LX' };
      }
    }
  }

  private cancel(id: string) {
    this.active.get(id)?.abort();
    this.active.delete(id);
    this.revoke(id);
  }

  private fileName(id: string) { return 'lx-' + id.slice(3) + '.json'; }

  private async save(script: LxScript) {
    const { info, source } = script;
    const temp = join(this.directory, randomUUID() + '.tmp');
    try {
      await mkdir(this.directory, { recursive: true });
      await writeFile(temp, JSON.stringify({ format: 1, source, enabled: info.enabled }),
        { mode: 0o600, flag: 'wx', flush: true });
      await rename(temp, join(this.directory, this.fileName(info.id)));
    } catch {
      await rm(temp, { force: true }).catch(() => undefined);
      throw new PluginError('无法保存 LX 音源，请检查本地存储后重试。');
    }
    if (this.installed.has(info.id)) this.cancel(info.id);
    this.installed.set(info.id, script);
  }

  private write<T>(run: () => Promise<T>): Promise<T> {
    const result = this.writes.then(run);
    this.writes = result.then(() => {}, () => {});
    return result;
  }
}
