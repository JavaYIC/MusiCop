import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginInfo, ResolvedAudio, Song } from '../shared/contracts.js';
import { publicHttpsUrl, readPublicJson } from './public-https.js';
import type { ResolverProgress } from '../shared/playback-planner.js';

export class PluginError extends Error {}

interface PluginTrack {
  providerName: string;
  track: Song;
  lyrics: string;
  url: string;
}

interface Catalog {
  info: PluginInfo;
  tracks: PluginTrack[];
}

interface Resolver {
  info: PluginInfo;
  endpoint: URL;
  mediaOrigins: ReadonlySet<string>;
}

type Plugin = Catalog | Resolver;

const maxManifestBytes = 512 * 1024;
const maxTracks = 200;
const maxMediaOrigins = 16;
const resolverTimeoutMs = 2300;
const resolutionBudgetMs = 6000;
const maxResolverBytes = 16 * 1024;
const pluginIdPattern = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u;
const trackIdPattern = /^[a-z0-9][a-z0-9_-]*$/u;
const neteaseIdPattern = /^[1-9][0-9]{0,19}$/u;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9a-z-]+(?:\.[0-9a-z-]+)*)?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/iu;
const fileNamePattern = /^catalog-([a-z0-9]+(?:[.-][a-z0-9]+)*)\.json$/u;

function manifestObject(value: unknown, fields: string[], context: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new PluginError(`${context}应为 JSON 对象。`);
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !fields.includes(key))) {
    throw new PluginError(`${context}含有插件格式 v1 未定义的字段。`);
  }
  return record;
}

function label(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new PluginError(`${field}应为单行文本。`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new PluginError(`${field}应包含 1 至 ${maxLength} 个字符。`);
  }
  return trimmed;
}

function identifier(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== 'string' || value.length > 64 || !pattern.test(value)) {
    throw new PluginError(`${field}的格式无效。`);
  }
  return value;
}

function streamUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value) || /[\s\\]/u.test(value)) {
    throw new PluginError('歌曲地址必须为有效的公网 HTTPS URL。');
  }
  const url = publicHttpsUrl(value);
  if (!url) {
    throw new PluginError('歌曲地址必须使用公网域名和默认 HTTPS 端口。');
  }
  return url.href;
}

function lyricsText(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 32_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw new PluginError('歌词应为不超过 32000 个字符的文本。');
  }
  return value.replace(/\r\n?/gu, '\n');
}

function durationMs(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 86_400_000) {
    throw new PluginError('歌曲时长应为合法的毫秒整数。');
  }
  return value;
}

function parseTracks(rows: unknown, id: string, name: string): PluginTrack[] {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > maxTracks) {
    throw new PluginError(`插件应包含 1 至 ${maxTracks} 首歌曲。`);
  }

  const trackIds = new Set<string>();
  return rows.map((record: unknown, index: number): PluginTrack => {
    try {
      const fields = manifestObject(record, ['id', 'title', 'artist', 'album', 'streamUrl', 'lyrics', 'durationMs'], '歌曲条目');
      const trackId = identifier(fields.id, trackIdPattern, '歌曲 ID');
      if (trackIds.has(trackId)) throw new PluginError('歌曲 ID 重复。');
      trackIds.add(trackId);

      return {
        providerName: name,
        track: {
          id: `${id}:${trackId}`,
          source: 'plugin',
          title: label(fields.title, '歌名', 160),
          artist: label(fields.artist, '表演者', 160),
          album: fields.album === undefined ? name : label(fields.album, '专辑', 160),
          durationMs: durationMs(fields.durationMs),
        },
        lyrics: lyricsText(fields.lyrics),
        url: streamUrl(fields.streamUrl),
      };
    } catch (error) {
      if (!(error instanceof PluginError)) throw error;
      throw new PluginError(`第 ${index + 1} 首歌曲：${error.message}`);
    }
  });
}

function resolverUrl(value: unknown, field: string): URL {
  const url = typeof value === 'string' && value.length <= 2048 && /^https:\/\//i.test(value) && !/[\s\\#]/u.test(value)
    ? publicHttpsUrl(value)
    : undefined;
  if (!url) {
    throw new PluginError(`${field}应使用公网域名和默认 HTTPS 端口。`);
  }
  return url;
}

function parsePlugin(value: unknown): Plugin {
  const fields = ['apiVersion', 'type', 'id', 'name', 'version', 'tracks', 'endpoint', 'mediaOrigins'];
  const manifest = manifestObject(value, fields, '插件清单');
  const { type } = manifest;
  if (manifest.apiVersion !== 1 || (type !== 'catalog' && type !== 'resolver')) {
    throw new PluginError('当前版本支持 apiVersion 为 1 的 catalog 和 resolver 插件。');
  }
  const id = identifier(manifest.id, pluginIdPattern, '插件 ID');
  const name = label(manifest.name, '插件名称', 80);
  const version = label(manifest.version, '插件版本', 40);
  if (!versionPattern.test(version)) throw new PluginError('插件版本应采用 1.0.0 这样的格式。');

  if (type === 'catalog') {
    if (Object.hasOwn(manifest, 'endpoint') || Object.hasOwn(manifest, 'mediaOrigins')) {
      throw new PluginError('曲目目录应通过 tracks 声明曲目。');
    }
    const tracks = parseTracks(manifest.tracks, id, name);
    return { info: { id, name, version, type, trackCount: tracks.length }, tracks };
  }

  if (Object.hasOwn(manifest, 'tracks')) {
    throw new PluginError('动态音源应通过 endpoint 声明查询地址。');
  }
  const endpoint = resolverUrl(manifest.endpoint, '查询地址');
  if (endpoint.href.includes('?')) throw new PluginError('查询地址应省略查询参数。');
  const origins = manifest.mediaOrigins;
  if (!Array.isArray(origins) || origins.length === 0 || origins.length > maxMediaOrigins) {
    throw new PluginError(`动态音源应声明 1 至 ${maxMediaOrigins} 个媒体来源。`);
  }
  const mediaOrigins = new Set<string>();
  for (const origin of origins) {
    const url = resolverUrl(origin, '媒体来源');
    if (url.href !== url.origin + '/') throw new PluginError('媒体来源只填写 HTTPS 域名。');
    if (mediaOrigins.has(url.origin)) throw new PluginError('媒体来源声明重复。');
    mediaOrigins.add(url.origin);
  }

  return { info: { id, name, version, type, resolverOrigin: endpoint.origin, trackCount: 0 }, endpoint, mediaOrigins };
}

async function resolveTrack(
  plugin: Resolver,
  id: string,
  expectedDuration: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<ResolvedAudio | undefined> {
  const requestUrl = new URL(plugin.endpoint);
  requestUrl.searchParams.set('id', id);
  const result = await readPublicJson(requestUrl, { timeoutMs, maxBytes: maxResolverBytes, signal });
  if (result.status !== 200) return undefined;

  const fields = ['url', 'durationMs', 'downloadAllowed', 'attribution', 'licenseUrl'];
  const entry = manifestObject(result.data, fields, '音源响应');
  const url = resolverUrl(entry.url, '音源地址');
  if (!plugin.mediaOrigins.has(url.origin) || typeof entry.downloadAllowed !== 'boolean') return undefined;

  const duration = durationMs(entry.durationMs);
  if (duration === 0 || Math.abs(duration - expectedDuration) > Math.max(3000, expectedDuration * 0.02)) {
    return undefined;
  }

  return {
    url: url.href,
    durationMs: duration,
    downloadAllowed: entry.downloadAllowed,
    attribution: entry.attribution === undefined ? undefined : label(entry.attribution, '署名', 320),
    licenseUrl: entry.licenseUrl === undefined ? undefined : resolverUrl(entry.licenseUrl, '授权说明地址').href,
    providerId: plugin.info.id,
    providerKind: 'plugin',
    providerName: plugin.info.name,
  };
}

async function readManifest(filePath: string): Promise<Buffer> {
  const handle = await open(filePath, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > maxManifestBytes) {
      throw new PluginError('插件文件应为不超过 512 KB 的普通文件。');
    }

    const bytes = Buffer.alloc(stats.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stats.size) throw new PluginError('插件文件读写期间发生变化，请重试。');
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

function parseManifest(bytes: Buffer): Plugin {
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new PluginError('插件清单应为有效的 UTF-8 JSON 文件。');
  }
  return parsePlugin(manifest);
}

function searchText(text: string): string {
  return text.normalize('NFKC').toLowerCase();
}

export class PluginCatalog {
  private installed: Promise<Map<string, Plugin>> | undefined;
  private pendingWrites: Promise<void> = Promise.resolve();

  constructor(
    private readonly directory: string,
    private readonly revoke: (id: string) => void = () => {},
  ) {}

  async list(): Promise<PluginInfo[]> {
    const plugins = await this.load();
    return Array.from(plugins.values(), ({ info }) => info)
      .sort((first, second) => first.name.localeCompare(second.name, 'zh-CN'));
  }

  async install(
    filePath: string,
    confirm: (next: PluginInfo, previous?: PluginInfo) => Promise<boolean>,
  ): Promise<PluginInfo | null> {
    const bytes = await readManifest(filePath).catch((error: unknown) => {
      if (error instanceof PluginError) throw error;
      throw new PluginError('无法读取插件文件，请确认文件可以打开。');
    });
    const plugin = parseManifest(bytes);

    return this.write(async () => {
      const plugins = await this.load();
      const previous = plugins.get(plugin.info.id)?.info;
      if ((previous || plugin.info.type === 'resolver') && !await confirm(plugin.info, previous)) return null;
      const target = this.pluginPath(plugin.info.id);
      const staging = join(this.directory, `${randomUUID()}.tmp`);
      try {
        await writeFile(staging, bytes, { flag: 'wx', mode: 0o600, flush: true });
        await rename(staging, target);
      } catch {
        await rm(staging, { force: true }).catch(() => undefined);
        throw new PluginError('无法保存插件，请检查本地存储后重试。');
      }
      plugins.set(plugin.info.id, plugin);
      if (previous) this.revoke(plugin.info.id);
      return plugin.info;
    });
  }

  async uninstall(id: string): Promise<boolean> {
    identifier(id, pluginIdPattern, '插件 ID');
    return this.write(async () => {
      const plugins = await this.load();
      if (!plugins.has(id)) return false;

      try {
        await rm(this.pluginPath(id), { force: true });
      } catch {
        throw new PluginError('无法移除插件，请检查本地存储后重试。');
      }
      plugins.delete(id);
      this.revoke(id);
      return true;
    });
  }

  async search(query: string): Promise<Song[]> {
    const terms = searchText(query).trim().split(/\s+/u).filter(Boolean);
    const songs: Song[] = [];
    for (const catalog of (await this.load()).values()) {
      if (!('tracks' in catalog)) continue;
      for (const { track } of catalog.tracks) {
        const text = searchText(`${track.title} ${track.artist} ${track.album} ${catalog.info.name}`);
        if (terms.every((term) => text.includes(term))) songs.push(track);
      }
    }
    return songs;
  }

  async find(id: string): Promise<PluginTrack | undefined> {
    const separator = id.indexOf(':');
    if (separator < 1) return undefined;
    const catalogId = id.slice(0, separator);
    const catalog = (await this.load()).get(catalogId);
    if (!catalog || !('tracks' in catalog)) return undefined;
    return catalog.tracks.find(({ track }) => track.id === id);
  }

  async resolve(id: string, expectedDuration: number, signal: AbortSignal, progress: ResolverProgress): Promise<ResolvedAudio | undefined> {
    if (typeof id !== 'string' || !neteaseIdPattern.test(id) || !Number.isFinite(expectedDuration) || expectedDuration <= 0) {
      return undefined;
    }

    const plugins = await this.load();
    const resolvers = [...plugins.values()]
      .filter((plugin): plugin is Resolver => 'endpoint' in plugin)
      .sort((first, second) => first.info.id.localeCompare(second.info.id));
    for (const resolver of resolvers) {
      if (plugins.get(resolver.info.id) !== resolver || progress.tried.has(resolver.info.id)) continue;
      const timeLeft = Math.floor(resolutionBudgetMs - progress.spentMs);
      if (signal.aborted || timeLeft <= 0) break;
      progress.tried.add(resolver.info.id);
      const started = performance.now();
      const resolved = await resolveTrack(resolver, id, expectedDuration, Math.min(timeLeft, resolverTimeoutMs), signal)
        .catch(() => undefined);
      progress.spentMs += performance.now() - started;
      if (resolved && !signal.aborted && plugins.get(resolver.info.id) === resolver) return resolved;
    }
    return undefined;
  }

  private load(): Promise<Map<string, Plugin>> {
    this.installed ??= this.readInstalledPlugins().catch(() => {
      this.installed = undefined;
      throw new PluginError('无法打开本地插件目录。');
    });
    return this.installed;
  }

  private async readInstalledPlugins(): Promise<Map<string, Plugin>> {
    await mkdir(this.directory, { recursive: true });
    const entries = await readdir(this.directory, { withFileTypes: true });
    const plugins = new Map<string, Plugin>();
    for (const entry of entries) {
      const id = fileNamePattern.exec(entry.name)?.[1];
      if (!entry.isFile() || !id) continue;

      try {
        const plugin = parseManifest(await readManifest(join(this.directory, entry.name)));
        if (plugin.info.id === id) plugins.set(id, plugin);
      } catch {
        // A damaged file should not prevent other plugins from loading.
      }
    }
    return plugins;
  }

  private pluginPath(id: string): string {
    return join(this.directory, `catalog-${id}.json`);
  }

  private write<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pendingWrites.then(operation);
    this.pendingWrites = result.then(() => undefined, () => undefined);
    return result;
  }
}
