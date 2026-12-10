import { dialog, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, rename, rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Language, ResolvedAudio, Song, StreamResult } from '../shared/contracts.js';
import { openPublicHttps, publicHttpsUrl } from './public-https.js';

const maxAudioBytes = 128 * 1024 * 1024;
const lifetimeMs = 60 * 60 * 1000;

const audioTypes: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
};

const extensionByType = new Map(Object.entries(audioTypes).map(([extension, type]) => [type, extension]));
extensionByType.set('audio/ogg', '.ogg');
extensionByType.set('audio/x-flac', '.flac');
extensionByType.set('audio/x-wav', '.wav');
extensionByType.set('audio/x-m4a', '.m4a');
extensionByType.set('audio/opus', '.opus');
extensionByType.set('application/ogg', '.ogg');

interface Entry {
  media: ResolvedAudio;
  song: Song;
  url: URL;
  expires: number;
}

export class AudioSourceError extends Error {}

function getAudioType(res: IncomingMessage, url: URL): string {
  const header = res.headers['content-type']?.split(';')[0].trim().toLowerCase();
  const detected = header && extensionByType.get(header);
  if (detected) return audioTypes[detected];

  const extension = path.extname(url.pathname).toLowerCase();
  if ((!header || header === 'application/octet-stream') && Object.hasOwn(audioTypes, extension)) {
    return audioTypes[extension];
  }
  throw new AudioSourceError('音源没有返回可识别的音频。');
}

function checkSize(res: IncomingMessage): void {
  const total = res.headers['content-range']?.match(/\/(\d+)$/)?.[1] ?? res.headers['content-length'];
  if (total && Number(total) > maxAudioBytes) throw new AudioSourceError('音频文件超过支持的大小。');
}

function limitAudio(): Transform {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxAudioBytes) callback(new AudioSourceError('音频文件超过支持的大小。'));
      else callback(null, chunk);
    },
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
  private readonly entries = new Map<string, Entry>();
  private downloadOpen = false;

  register(song: Song, media: ResolvedAudio): StreamResult {
    const url = publicHttpsUrl(media.url);
    if (!url) throw new AudioSourceError('音源地址格式有误。');
    const token = randomUUID();
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.expires <= now || this.entries.size >= 128) this.entries.delete(key);
    }
    this.entries.set(token, { media, song, url, expires: now + lifetimeMs });
    return {
      ok: true,
      url: 'app://player/stream/' + token,
      media: {
        providerName: media.providerName,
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
    if (range && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range)) {
      return new Response(null, { status: 416 });
    }
    let incoming: IncomingMessage | undefined;
    try {
      incoming = await openPublicHttps(entry.url, { signal: request.signal, range });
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
      const limited = limitAudio();
      incoming.on('error', (error: Error) => limited.destroy(error));
      limited.once('close', () => incoming?.destroy());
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
    if (this.downloadOpen) throw new AudioSourceError('已有一首歌正在下载。');
    this.downloadOpen = true;
    try {
      return await this.save(owner, entry, language);
    } finally {
      this.downloadOpen = false;
    }
  }

  private async save(owner: BrowserWindow, entry: Entry, language: Language): Promise<'saved' | 'cancelled'> {
    const knownExtension = path.extname(entry.url.pathname).toLowerCase();
    const knownType = Object.hasOwn(audioTypes, knownExtension)
      ? audioTypes[knownExtension]
      : await this.probeType(entry.url);
    const expectedExtension = extensionByType.get(knownType);
    const chosen = await dialog.showSaveDialog(owner, {
      title: language === 'en' ? 'Download track' : '下载歌曲',
      defaultPath: filenameFor(entry.song, knownType, language),
      filters: expectedExtension ? [{ name: language === 'en' ? 'Audio' : '音频', extensions: [expectedExtension.slice(1)] }] : undefined,
    });
    if (chosen.canceled || !chosen.filePath) return 'cancelled';

    const destination = chosen.filePath;
    const existing = await fileIdentity(destination);
    const temporary = path.join(path.dirname(destination), '.musicop-' + randomUUID() + '.tmp');
    const signal = AbortSignal.timeout(5 * 60 * 1000);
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
      await rename(temporary, destination);
      return 'saved';
    } catch (error) {
      if (error instanceof AudioSourceError) throw error;
      throw new AudioSourceError('下载失败，请检查网络和保存位置后重试。');
    } finally {
      response?.destroy();
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  private async probeType(url: URL): Promise<string> {
    const response = await openPublicHttps(url, { range: 'bytes=0-0' });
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
