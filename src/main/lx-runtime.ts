import { app, WebContentsView, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Song } from '../shared/contracts.js';
import type { LxRuntime, LxScript } from './lx-plugins.js';
import { lxLimits, LxRequests } from './lx-budget.js';
import { lxRequest } from './lx-http.js';

interface Job {
  finish(result?: string): void;
  online: boolean;
  signal: AbortSignal;
  requests: LxRequests;
}

const policy = "default-src 'none'; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const page = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + policy + '">');

function publicTrack(song: Song) {
  const seconds = Math.round(song.durationMs / 1000);
  return {
    source: 'wy', songmid: song.id, name: song.title, singer: song.artist, albumName: song.album,
    interval: [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':'),
  };
}

// A detached, ephemeral Chromium renderer hosts only the worker supervisor.
// There is no player preload, app protocol, persistent partition or Node in the worker.
export class LxSandbox implements LxRuntime {
  private host?: { view: WebContentsView; ready: Promise<void> };
  private readonly jobs = new Map<string, Job>();
  private idle?: NodeJS.Timeout;

  private createHost() {
    const view = new WebContentsView({ webPreferences: {
      sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false,
      contextIsolation: true, webSecurity: true, devTools: false, backgroundThrottling: false,
      partition: 'lx-' + randomUUID(), preload: join(__dirname, '../preload/lx.js'),
    } });
    const wc = view.webContents;
    wc.session.setPermissionCheckHandler(() => false);
    wc.session.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
    wc.session.on('will-download', event => event.preventDefault());
    wc.session.webRequest.onBeforeRequest((details, reply) => {
      reply({ cancel: details.url !== page && !details.url.startsWith('blob:') });
    });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => event.preventDefault());
    wc.once('render-process-gone', () => this.dispose());
    wc.ipc.on('lx:done', (_event, id: string, result: unknown) => {
      this.jobs.get(id)?.finish(typeof result === 'string' && result.length <= 4096 ? result : undefined);
    });
    wc.ipc.on('lx:abort', (_event, id: string, key: number) => {
      this.jobs.get(id)?.requests.abort(key);
    });
    wc.ipc.on('lx:request', (_event, id: string, key: number, url: unknown, timeout: number) => {
      void this.request(wc, id, key, url, timeout);
    });
    return { view, ready: wc.loadURL(page) };
  }

  private async request(wc: WebContents, id: string, key: number, url: unknown, timeout: number) {
    const job = this.jobs.get(id);
    if (!job) return;
    const controller = job.requests.begin(key);
    if (controller === 'invalid') {
      job.finish();
      return;
    }
    if (controller === 'busy' || !job.online) {
      job.requests.complete(key);
      wc.send('lx:reply', id, key);
      return;
    }
    const ms = Number.isFinite(timeout) && timeout > 0 ? Math.min(lxLimits.requestMs, Math.ceil(timeout)) : lxLimits.requestMs;
    const signal = AbortSignal.any([job.signal, controller.signal, AbortSignal.timeout(ms)]);
    const reply = await lxRequest(url, signal).catch(() => undefined);
    job.requests.complete(key);
    if (this.jobs.has(id) && !controller.signal.aborted && !wc.isDestroyed()) wc.send('lx:reply', id, key, reply);
  }

  run(script: LxScript, signal: AbortSignal, song?: Song): Promise<string | undefined> {
    if (signal.aborted || this.jobs.size >= 4 || app.commandLine.hasSwitch('no-sandbox')) {
      return Promise.resolve(undefined);
    }
    clearTimeout(this.idle);
    const host = this.host ??= this.createHost();
    const wc = host.view.webContents;
    const id = randomUUID();
    return new Promise(resolve => {
      const abort = () => finish();
      const finish = (result?: string) => {
        const job = this.jobs.get(id);
        if (!job) return;
        this.jobs.delete(id);
        signal.removeEventListener('abort', abort);
        job.requests.cancelPending();
        if (!wc.isDestroyed()) wc.send('lx:stop', id);
        if (!this.jobs.size) this.idle = setTimeout(() => this.dispose(), 60_000);
        resolve(result);
      };
      this.jobs.set(id, { finish, online: Boolean(song), signal, requests: new LxRequests() });
      signal.addEventListener('abort', abort, { once: true });
      void host.ready.then(() => {
        if (this.jobs.has(id)) wc.send('lx:run', id, script.info, script.source, song && publicTrack(song));
      }).catch(abort);
    });
  }

  dispose(): void {
    for (const job of this.jobs.values()) job.finish();
    clearTimeout(this.idle);
    const wc = this.host?.view.webContents;
    this.host = undefined;
    if (wc && !wc.isDestroyed()) wc.close();
  }
}
