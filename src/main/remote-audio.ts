import { audioContentType, audioTypes, extensionByType } from './audio-content-type.js';
import { dialog, type BrowserWindow, type SaveDialogOptions, type SaveDialogReturnValue } from 'electron';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { constants, copyFile, lstat, rename, rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { addAbortSignal, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Language, PlaylistDownloadProgress, ResolvedAudio, Song, StreamResult } from '../shared/contracts.js';
import { libraryLimits } from '../shared/ui-state.js';
import { openPublicHttps, publicHttpsUrl } from './public-https.js';
import { probeMedia, type MediaProbeResult } from './media-probe.js';
import { kuwoMediaUrl } from '../shared/kuwo-catalog.js';
import { OggTail } from './ogg-tail.js';
import { PlaybackAudioCache } from './lyric-generation/playback-cache.js';

const maxAudioBytes = 128 * 1024 * 1024;
const lifetimeMs = 60 * 60 * 1000;

interface Entry {
  media: ResolvedAudio;
  song: Song;
  url: URL;
  expires: number;
  revoked?: AbortController;
}

export class AudioSourceError extends Error {}

function getAudioType(res: IncomingMessage, url: URL): string {
  const type = audioContentType(res, url);
  if (type) return type;
  throw new AudioSourceError('音源没有返回可识别的音频。');
}

function checkSize(res: IncomingMessage): void {
  const total = res.headers['content-range']?.match(/\/(\d+)$/)?.[1] ?? res.headers['content-length'];
  if (total && Number(total) > maxAudioBytes) throw new AudioSourceError('音频文件超过支持的大小。');
}

function limitAudio(capture?: (chunk?: Buffer) => void): Transform {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxAudioBytes) callback(new AudioSourceError('音频文件超过支持的大小。'));
      else {
        capture?.(chunk);
        callback(null, chunk);
      }
    },
    flush(callback) { capture?.(); callback(); },
  });
}

function filenameFor(song: Song, type: string, language: Language): string {
  const title = [song.title, song.artist].filter(Boolean).join(' - ');
  const clean = title.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 155).replace(/[. ]+$/, '');
  const extension = extensionByType.get(type) ?? '.audio';
  const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
  const fallback = language === 'en' ? 'MusiCop Music' : 'MusiCop 音乐';
  return (!clean || reserved.test(clean) ? fallback : clean) + extension;
}

async function fileIdentity(destination: string): Promise<string | null> {
  try {
    const info = await lstat(destination);
    if (!info.isFile() || info.isSymbolicLink()) throw new AudioSourceError('请选择可写入的普通文件。');
    return [info.dev, info.ino, info.size, info.mtimeMs].join('/');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export class RemoteAudio {
  readonly alignmentCache = new PlaybackAudioCache();
  private readonly entries = new Map<string, Entry>();
  private readonly pluginScopes = new Map<string, AbortController>();
  private transfer?: { cancel(): Promise<void> };
  private playlistTransfer?: AbortController;
  private prepared?: {
    key: string; incoming: IncomingMessage; prefix: Buffer[]; timer: ReturnType<typeof setTimeout>;
  };
  private suffix?: {
    key: string; tail: OggTail; take(range: string): Promise<Response | undefined>; timer: ReturnType<typeof setTimeout>;
  };

  get activeDownload() { return this.transfer; }

  constructor(
    private readonly selectDestination: (owner: BrowserWindow, options: SaveDialogOptions) => Promise<SaveDialogReturnValue>
      = (owner, options) => dialog.showSaveDialog(owner, options),
  ) {}

  discardPrepared(): void {
    this.discardSuffix();
    const pending = this.prepared;
    if (!pending) return;
    this.prepared = undefined;
    clearTimeout(pending.timer);
    pending.incoming.destroy();
  }

  private discardSuffix(): void {
    const active = this.suffix;
    this.suffix = undefined;
    if (!active) return;
    clearTimeout(active.timer);
    active.tail.cancel();
  }

  // Only the built-in Kuwo reader may pass its already validated stream to
  // the audio element. Keep one unopened stream, scoped to a single grant.
  async prepareKuwo(song: Song, url: URL, signal: AbortSignal, readTail = false,
    verify?: 'vorbis' | { mp3Bytes: number }): Promise<MediaProbeResult | URL | 'gone'> {
    if (signal.aborted) return 'cancelled';
    if (kuwoMediaUrl(url.href)?.href !== url.href) return 'blocked';
    const tail = readTail ? OggTail.start(url, maxAudioBytes) : undefined;
    const abort = () => tail?.cancel();
    signal.addEventListener('abort', abort, { once: true });
    let body: { incoming: IncomingMessage; prefix: Buffer[] } | undefined;
    let gone = false;
    let result = await probeMedia(url, song.durationMs, signal, {
      onGone: () => { gone = true; },
      maxBytes: maxAudioBytes,
      referenceMp3Bytes: verify && verify !== 'vorbis' ? verify.mp3Bytes : undefined,
      onStream: (incoming, prefix) => { body = { incoming, prefix }; },
    });
    if (result === 'ok' && verify === 'vorbis' && (!body || !tail ||
        !await tail.verify(body.incoming, body.prefix, song.durationMs) || body.incoming.errored || body.incoming.aborted)) {
      result = 'invalid-media';
    }
    signal.removeEventListener('abort', abort);
    if (signal.aborted || result !== 'ok') {
      body?.incoming.destroy();
      tail?.cancel();
      return signal.aborted ? 'cancelled' : gone && result === 'invalid-media' ? 'gone' : result;
    }
    // Always use the restricted reader, even if a short initial response
    // already ended and the player must reopen it with its own Range.
    const playback = this.register(song, {
      providerKind: 'builtin', providerId: 'kuwo', providerName: '酷我音乐',
      url: url.href, durationMs: song.durationMs, downloadAllowed: false,
    });
    if (!playback.ok) {
      body?.incoming.destroy();
      tail?.cancel();
      return 'invalid-media';
    }
    this.discardPrepared();
    const key = playback.url;
    if (body) {
      const timer = setTimeout(() => this.discardPrepared(), 2000);
      timer.unref();
      this.prepared = { key, ...body, timer };
    }
    const take = body && tail?.bind(body.incoming);
    if (take && tail) {
      const timer = setTimeout(() => this.discardSuffix(), 2000);
      timer.unref();
      this.suffix = { key, tail, take, timer };
    } else tail?.cancel();
    return new URL(key);
  }

  revokePlugin(id: string): void {
    // A long transfer can outlive its entry in the bounded playback cache.
    const scope = this.pluginScopes.get(id);
    if (!scope) return;
    this.pluginScopes.delete(id);
    scope.abort();
    this.alignmentCache.clear();
    for (const [token, entry] of this.entries) {
      if (entry.revoked === scope) this.entries.delete(token);
    }
  }

  private grant(song: Song, media: ResolvedAudio): Entry {
    const url = publicHttpsUrl(media.url);
    if (!url) throw new AudioSourceError('音源地址格式有误。');
    let revoked: AbortController | undefined;
    if (media.providerKind === 'plugin') {
      revoked = this.pluginScopes.get(media.providerId) ?? new AbortController();
      this.pluginScopes.set(media.providerId, revoked);
    }
    return { media, song, url, expires: Date.now() + lifetimeMs, revoked };
  }

  alignmentGrant(song: Song, media: ResolvedAudio) {
    if (media.downloadAllowed !== true || song.source !== 'netease') return;
    const entry = this.grant(song, media);
    return { url: entry.url, revoked: entry.revoked?.signal };
  }

  register(song: Song, media: ResolvedAudio): StreamResult {
    const entry = this.grant(song, media);
    const { revoked } = entry;
    const token = randomUUID();
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.expires <= now || this.entries.size >= 128) this.entries.delete(key);
    }
    this.entries.set(token, entry);
    return {
      ok: true,
      url: 'app://player/stream/' + token,
      media: {
        providerName: media.providerName,
        pluginId: revoked ? media.providerId : undefined,
        durationMs: media.durationMs || undefined,
        attribution: media.attribution,
        licenseUrl: media.licenseUrl,
        downloadToken: media.downloadAllowed ? token : undefined,
      },
    };
  }

  async response(token: string, request: Request): Promise<Response> {
    const entry = this.entries.get(token);
    if (!entry || entry.expires <= Date.now()) return new Response(null, { status: 404 });
    const range = request.headers.get('range') ?? undefined;
    if (range) {
      const parts = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(range);
      if (!parts || (!parts[1] && !Number(parts[2])) ||
          (parts[1] && parts[2] && Number(parts[1]) > Number(parts[2]))) {
        return new Response(null, { status: 416 });
      }
    }
    let incoming: IncomingMessage | undefined;
    try {
      const signal = entry.revoked ? AbortSignal.any([request.signal, entry.revoked.signal]) : request.signal;
      signal.throwIfAborted();
      if (range && range !== 'bytes=0-' && this.suffix?.key === 'app://player/stream/' + token) {
        // The suffix owns its two single-use reads. Keep the original expiry
        // and grant binding even if a regular seek lands between them.
        const reply = await this.suffix.take(range);
        signal.throwIfAborted();
        if (reply) return reply;
      }
      const start = this.prepared;
      let prefix: Buffer[] | undefined;
      if (start?.key === 'app://player/stream/' + token) {
        this.prepared = undefined;
        clearTimeout(start.timer);
        if ((range === 'bytes=0-' || (!range && start.incoming.statusCode === 200)) &&
            !start.incoming.destroyed && !start.incoming.readableEnded && !start.incoming.errored) {
          incoming = addAbortSignal(signal, start.incoming);
          prefix = start.prefix;
        } else start.incoming.destroy();
      }
      incoming ??= await openPublicHttps(entry.url, { signal, range, media: true,
        backup: entry.media.providerKind === 'builtin' && entry.media.providerId === 'kuwo' });
      signal.throwIfAborted();
      const status = incoming.statusCode ?? 502;
      if (status === 416) {
        const total = incoming.headers['content-range'];
        incoming.destroy();
        return new Response(null, { status: 416, headers: total ? { 'Content-Range': total } : {} });
      }
      if (status !== 200 && status !== 206) throw new AudioSourceError('音源暂时不可用。');
      checkSize(incoming);
      const headers = new Headers({
        'Content-Type': getAudioType(incoming, entry.url),
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      });
      for (const name of ['accept-ranges', 'content-range', 'content-length'] as const) {
        const value = incoming.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      const limited = limitAudio(this.alignmentCache.capture(
        entry.song, entry.media, incoming, headers.get('Content-Type')!, signal, entry.revoked?.signal,
      ));
      incoming.on('error', (error: Error) => limited.destroy(error));
      limited.once('close', () => incoming?.destroy());
      if (prefix) for (const chunk of prefix) limited.write(chunk);
      incoming.pipe(limited);
      const body = Readable.toWeb(limited) as unknown as ReadableStream<Uint8Array<ArrayBuffer>>;
      return new Response(body, { status, headers });
    } catch {
      incoming?.destroy();
      return new Response(null, { status: 502 });
    }
  }

  async download(owner: BrowserWindow, token: string, language: Language = 'zh-CN'): Promise<'saved' | 'cancelled'> {
    const entry = this.entries.get(token);
    if (!entry || entry.expires <= Date.now() || !entry.media.downloadAllowed) {
      throw new AudioSourceError('下载地址已失效，请重新播放这首歌。');
    }
    if (this.transfer) throw new AudioSourceError('已有一首歌正在下载。');
    const controller = new AbortController();
    const signal = entry.revoked ? AbortSignal.any([controller.signal, entry.revoked.signal]) : controller.signal;
    const saving = this.save(owner, entry, language, signal);
    this.transfer = {
      async cancel() {
        controller.abort();
        // The original caller receives any save error. Closing must also wait
        // for the pipeline and its temporary file cleanup to finish.
        await saving.catch(() => {});
      },
    };
    try {
      return await saving;
    } catch (error) {
      if (controller.signal.aborted) return 'cancelled';
      throw error;
    } finally {
      this.transfer = undefined;
    }
  }

  cancelPlaylist(): void { this.playlistTransfer?.abort(); }

  /** One native directory choice for the entire selection. The renderer cannot
   * specify a file, URL or permission. Batch grants never evict playback URLs. */
  async downloadPlaylist(
    owner: BrowserWindow, ids: string[], language: Language,
    resolve: (id: string, signal: AbortSignal) => Promise<{ song: Song; media: ResolvedAudio } | undefined>,
    progress: (value: PlaylistDownloadProgress) => void,
    choose: () => Promise<string | undefined> = async () => {
      const selection = await dialog.showOpenDialog(owner, {
        title: language === 'en' ? 'Choose download folder' : '选择批量下载目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (!selection.canceled) return selection.filePaths[0];
    },
  ): Promise<PlaylistDownloadProgress> {
    if (this.transfer) throw new AudioSourceError('已有一首歌正在下载。');
    if (!Array.isArray(ids) || !ids.length || ids.length > libraryLimits.tracks ||
        !Array.from(ids).every(id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id))) {
      throw new AudioSourceError('无效的歌曲列表。');
    }
    const queue = new Set(ids);
    const state = { total: queue.size, saved: 0, skipped: 0, failed: 0, stopped: false };
    const controller = new AbortController();
    const { signal } = controller;
    this.playlistTransfer = controller;
    const run = async () => {
      let folder: string | undefined;
      let failures = 0;
      for (const id of queue) {
        if (signal.aborted) break;
        try {
          const item = await resolve(id, signal);
          if (signal.aborted) break;
          if (!item || item.song.source !== 'netease' || item.song.id !== id || item.media.downloadAllowed !== true) {
            state.skipped++;
          } else {
            const entry = this.grant(item.song, item.media);
            folder ??= await choose();
            if (!folder || signal.aborted) { controller.abort(); break; }
            const task = entry.revoked ? AbortSignal.any([signal, entry.revoked.signal]) : signal;
            const result = await this.save(owner, entry, language, task, folder);
            if (result === 'saved') state.saved++;
            else state.skipped++;
          }
          failures = 0;
        } catch {
          if (signal.aborted) break;
          state.failed++;
          if (++failures >= 2) { state.stopped = true; break; }
        }
        progress({ ...state });
      }
      state.stopped ||= signal.aborted;
      return state;
    };
    const job = Promise.resolve().then(run);
    this.transfer = { async cancel() { controller.abort(); await job.catch(() => {}); } };
    try { return await job; }
    finally { this.transfer = undefined; this.playlistTransfer = undefined; }
  }

  private async save(owner: BrowserWindow, entry: Entry, language: Language, cancellation: AbortSignal, folder?: string): Promise<'saved' | 'cancelled'> {
    this.checkGrant(entry, cancellation);
    const knownExtension = path.extname(entry.url.pathname).toLowerCase();
    const knownType = Object.hasOwn(audioTypes, knownExtension)
      ? audioTypes[knownExtension]
      : await this.probeType(entry.url, cancellation);
    this.checkGrant(entry, cancellation);
    const expectedExtension = extensionByType.get(knownType);
    const filename = filenameFor(entry.song, knownType, language);
    const chosen = folder ? { canceled: false, filePath: path.join(folder, filename) } : await this.selectDestination(owner, {
      title: language === 'en' ? 'Download track' : '下载歌曲',
      defaultPath: filename,
      filters: expectedExtension ? [{ name: language === 'en' ? 'Audio' : '音频', extensions: [expectedExtension.slice(1)] }] : undefined,
    });
    if (chosen.canceled || !chosen.filePath) return 'cancelled';

    this.checkGrant(entry, cancellation);
    const destination = chosen.filePath;
    if (audioTypes[path.extname(destination).toLowerCase()] !== knownType) {
      throw new AudioSourceError('请选择与音频格式一致的文件扩展名。');
    }
    const existing = await fileIdentity(destination);
    if (folder && existing !== null) return 'cancelled';
    const temporary = path.join(path.dirname(destination), '.musicop-' + randomUUID() + '.tmp');
    const deadline = AbortSignal.timeout(5 * 60 * 1000);
    const signal = AbortSignal.any([cancellation, deadline]);
    let response: IncomingMessage | undefined;
    try {
      response = await openPublicHttps(entry.url, { signal });
      if (response.statusCode !== 200 || response.headers['content-range']) {
        throw new AudioSourceError('音源没有返回完整的下载文件。');
      }
      checkSize(response);
      if (getAudioType(response, entry.url) !== knownType) throw new AudioSourceError('下载时发现音频格式已变更。');
      await pipeline(response, limitAudio(), createWriteStream(temporary, { flags: 'wx' }), { signal });
      const expectedBytes = response.headers['content-length'];
      const { size } = await lstat(temporary);
      if (!size || (expectedBytes && Number(expectedBytes) !== size)) {
        throw new AudioSourceError('下载文件不完整，请重试。');
      }
      if (existing !== await fileIdentity(destination)) {
        throw new AudioSourceError('下载目标在保存期间发生了变化，请重新选择。');
      }
      this.checkGrant(entry, cancellation);
      if (folder) await copyFile(temporary, destination, constants.COPYFILE_EXCL);
      else await rename(temporary, destination);
      return 'saved';
    } catch (error) {
      if (error instanceof AudioSourceError) throw error;
      throw new AudioSourceError('下载失败，请检查网络和保存位置后重试。');
    } finally {
      response?.destroy();
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  private checkGrant(entry: Entry, cancellation: AbortSignal): void {
    if (cancellation.aborted || entry.expires <= Date.now()) {
      throw new AudioSourceError('下载地址已失效，请重新播放这首歌。');
    }
  }

  private async probeType(url: URL, signal?: AbortSignal): Promise<string> {
    const response = await openPublicHttps(url, { range: 'bytes=0-0', signal });
    try {
      if (response.statusCode !== 200 && response.statusCode !== 206) {
        throw new AudioSourceError('音源暂时不可下载。');
      }
      return getAudioType(response, url);
    } finally {
      response.destroy();
    }
  }
}
