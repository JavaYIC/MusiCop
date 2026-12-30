import { app, BrowserWindow, protocol, session, type BrowserWindowConstructorOptions } from 'electron';
import { WindowsPlayer, type PlayerWindow } from './player-host.js';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RemoteAudio } from './remote-audio.js';
import type { LocalRecordings } from './local-recordings.js';
import { LocalMusic } from './local-music.js';
import type { PodcastQueue } from './podcast-queue.js';

export const playerUrl = 'app://player/index.html';

export function restrictWindowNavigation(win: PlayerWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
}]);

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.gz': 'application/gzip',
};

const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' https: data:",
  "media-src 'self' https:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

async function localResponse(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const gloss = /^\/study-glosses\/([1-9]\d{0,18})\.json$/.exec(url.pathname);
  if (url.host === 'player' && gloss && request.method === 'GET') {
    const folder = path.join(app.getPath('userData'), 'study-glosses');
    const file = path.join(folder, gloss[1] + '.json');
    try {
      const info = await lstat(file);
      if (info.isFile() && info.size <= 256 * 1024 && (await lstat(folder)).isDirectory()) {
        const data = JSON.parse(await readFile(file, 'utf8'));
        if (data?.version === 1 && String(data.songId) === gloss[1] && Array.isArray(data.lines)) {
          return Response.json({ version: 1, songId: data.songId, lines: data.lines });
        }
      }
    } catch { /* Optional, per-recording corrections. */ }
    return Response.json({});
  }
  const isAudio = /^\/demo\/(morning|shore|lantern)\.wav$/.test(url.pathname);
  const isAppIcon = url.pathname === '/musicop.ico';
  const isRenderer = url.pathname === '/study-lexicon.json.gz' ||
    /^\/[a-zA-Z0-9_-]+\.(html|js|css)$/.test(url.pathname) ||
    /^\/demo-(morning|shore|lantern)\.webp$/.test(url.pathname);
  if (url.host !== 'player' || (!isAudio && !isRenderer && !isAppIcon)) {
    return new Response(null, { status: 404 });
  }

  const directory = isAudio || isAppIcon ? 'media' : 'renderer';
  const name = path.basename(url.pathname);
  let contents: Uint8Array<ArrayBuffer>;
  try {
    contents = new Uint8Array(await readFile(path.join(__dirname, '..', directory, name)));
  } catch {
    return new Response(null, { status: 404 });
  }

  const headers = new Headers({
    'Content-Type': contentTypes[path.extname(name)],
    'Content-Security-Policy': policy,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });

  if (isAudio) {
    headers.set('Accept-Ranges', 'bytes');
    const range = request.headers.get('Range');
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      const total = contents.length;
      const start = match?.[1] ? Number(match[1]) : Math.max(0, total - Number(match?.[2]));
      const end = match?.[1] && match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
      if (!match || !Number.isSafeInteger(start) || start >= total || start > end) {
        headers.set('Content-Range', 'bytes */' + total);
        return new Response(null, { status: 416, headers });
      }
      contents = contents.subarray(start, end + 1);
      headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + total);
      headers.set('Content-Length', String(contents.length));
      return new Response(contents, { status: 206, headers });
    }
  }
  headers.set('Content-Length', String(contents.length));
  return new Response(contents, { headers });
}

export class PlayerSession {
  podcasts?: PodcastQueue;
  readonly library = new LocalMusic(app.getPath('userData'));
  private readonly browserSession = session.fromPartition('musicop-player');
  private readonly mediaUrls = new Map<string, number>();

  constructor(remoteAudio: RemoteAudio, readonly local?: LocalRecordings) {
    this.browserSession.protocol.handle('app', (request) => {
      const url = new URL(request.url);
      const audio = /^app:\/\/player\/library-audio\/([a-f0-9-]{36})$/.exec(request.url);
      if (audio) return this.library.response(audio[1], request);
      const episode = /^app:\/\/player\/podcast-audio\/([a-f0-9-]{36})$/.exec(request.url);
      if (episode && this.podcasts) return this.podcasts.response(episode[1], request);
      const artwork = /^app:\/\/player\/library-art\/([a-f0-9]{64})$/.exec(request.url);
      if (artwork) return this.library.artwork(artwork[1], request);
      const recording = /^app:\/\/player\/local-recording\/([a-f0-9-]{36})$/.exec(request.url);
      if (recording && request.method === 'GET' && local) return local.response(recording[1], request);
      const stream = /^\/stream\/([a-f0-9-]{36})$/.exec(url.pathname);
      if (url.host === 'player' && stream && request.method === 'GET') {
        return remoteAudio.response(stream[1], request);
      }
      return localResponse(request);
    });
    this.browserSession.setPermissionCheckHandler(() => false);
    this.browserSession.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    this.browserSession.on('will-download', (event) => event.preventDefault());
    this.browserSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, ({ url, method, resourceType }, reply) => {
      const media = resourceType === 'media' && (this.mediaUrls.get(url) ?? 0) > Date.now();
      const image = resourceType === 'image' && /^https:\/\//.test(url);
      reply({ cancel: method !== 'GET' || !(media || image) });
    });
    this.browserSession.webRequest.onBeforeSendHeaders({ urls: ['https://*/*'] }, ({ requestHeaders }, reply) => {
      for (const name of Object.keys(requestHeaders)) {
        if (/^(authorization|cookie|referer)$/i.test(name)) delete requestHeaders[name];
      }
      reply({ requestHeaders });
    });
    this.browserSession.webRequest.onHeadersReceived({ urls: ['https://*/*'] }, ({ responseHeaders }, reply) => {
      for (const name of Object.keys(responseHeaders ?? {})) {
        if (/^set-cookie2?$/i.test(name)) delete responseHeaders![name];
      }
      reply({ responseHeaders });
    });
  }

  allowMedia(value: string): string {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('音源地址格式有误。');
    }
    url.hash = '';
    if (this.mediaUrls.size >= 256) {
      const oldest = this.mediaUrls.keys().next();
      if (!oldest.done) this.mediaUrls.delete(oldest.value);
    }
    this.mediaUrls.set(url.href, Date.now() + 4 * 60 * 60 * 1000);
    return url.href;
  }

  createWindow(): PlayerWindow {
    const options: BrowserWindowConstructorOptions = {
      width: 1280,
      height: 800,
      minWidth: 820,
      minHeight: 560,
      title: 'MusiCop',
      frame: false,
      // The player paints an opaque surface. Letting DWM supply its own
      // backdrop leaves a light band outside the client at mixed DPI.
      backgroundMaterial: 'none',
      icon: path.join(__dirname, '..', 'media', 'musicop.ico'),
      backgroundColor: '#11131c',
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        session: this.browserSession,
        preload: path.join(__dirname, '..', 'preload', 'index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    };
    const win = process.platform === 'win32' ? new WindowsPlayer(options) : new BrowserWindow(options);
    restrictWindowNavigation(win);
    if (win instanceof WindowsPlayer) {
      win.webContents.once('did-finish-load', () => {
        if (!win.isDestroyed()) win.active.show();
      });
    } else win.once('ready-to-show', () => win.show());
    void win.webContents.loadURL(playerUrl).catch(() => {
      if (!win.isDestroyed()) win.close();
    });
    return win;
  }
}
