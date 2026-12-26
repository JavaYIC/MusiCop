import type { ReportIssue } from '../shared/source-diagnostics.js';
import { probeMedia } from './media-probe.js';
import { publicHttpsUrl } from './public-https.js';
import { app, WebContentsView, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Song } from '../shared/contracts.js';
import type { LxRuntime, LxScript } from './lx-plugins.js';
import { lxLimits, LxRequests } from './lx-budget.js';
import { anonymousUrl, lxRequest, withLxParams } from './lx-http.js';
import { LxCatalog } from './lx-catalog.js';
import { lxPlatforms, resolveLx, type LxOffers } from './lx-playback.js';

interface Job {
  finish(result?: string): void;
  song?: Song;
  report?: ReportIssue;
  started: boolean;
  pending?: { turn: number; resolve(result?: string): void };
  signal: AbortSignal;
  requests: LxRequests;
  timedOut: Set<string>;
}

const policy = "default-src 'none'; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const page = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + policy + '">');

// A detached, ephemeral Chromium renderer hosts only the worker supervisor.
// There is no player preload, app protocol, persistent partition or Node in the worker.
export class LxSandbox implements LxRuntime {
  private host?: { view: WebContentsView; ready: Promise<void> };
  private readonly jobs = new Map<string, Job>();
  private idle?: NodeJS.Timeout;
  private readonly catalog = new LxCatalog();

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
    wc.ipc.on('lx:ready', (_event, id: string, offers: LxOffers) => {
      const job = this.jobs.get(id);
      if (!job || job.started) return;
      job.started = true;
      if (!job.song) return job.finish(lxPlatforms(offers).length ? 'ready' : undefined);
      let turn = 0;
      void resolveLx(job.song, offers, job.signal, this.catalog, play => new Promise(resolve => {
        if (job.signal.aborted || wc.isDestroyed()) return resolve(undefined);
        job.pending = { turn: ++turn, resolve };
        wc.send('lx:play', id, turn, play);
      }), { inspect: probeMedia, report: job.report }).then(job.finish, () => job.finish());
    });
    wc.ipc.on('lx:result', (_event, id: string, turn: number, result: unknown) => {
      const job = this.jobs.get(id);
      if (!job?.pending || job.pending.turn !== turn) return;
      job.requests.cancelPending();
      job.pending.resolve(typeof result === 'string' && result.length <= 4096 ? result : undefined);
      job.pending = undefined;
    });
    wc.ipc.on('lx:failed', (_event, id: string) => this.jobs.get(id)?.finish());
    wc.ipc.on('lx:abort', (_event, id: string, key: number) => {
      this.jobs.get(id)?.requests.abort(key);
    });
    wc.ipc.on('lx:request', (_event, id: string, key: number, url: unknown, timeout: number, params: unknown) => {
      void this.request(wc, id, key, url, timeout, params);
    });
    return { view, ready: wc.loadURL(page) };
  }

  private async request(wc: WebContents, id: string, key: number, url: unknown, timeout: number, params: unknown) {
    const job = this.jobs.get(id);
    if (!job) return;
    const target = withLxParams(url, params);
    const origin = target ? new URL(target).origin : undefined;
    const controller = job.requests.begin(key, !!job.pending && !!origin && !job.timedOut.has(origin));
    if (controller === 'invalid') {
      job.report?.('request-limit');
      job.finish();
      return;
    }
    if (controller === 'busy' || controller === 'denied' || !target || !origin) {
      if (controller === 'busy') job.report?.('request-limit');
      else if (!target) job.report?.(publicHttpsUrl(url) && !anonymousUrl(url) ? 'identity' : 'blocked');
      job.requests.complete(key);
      wc.send('lx:reply', id, key);
      return;
    }
    const ms = Number.isFinite(timeout) && timeout > 0 ? Math.min(lxLimits.requestMs, Math.ceil(timeout)) : lxLimits.requestMs;
    const deadline = AbortSignal.timeout(ms);
    const signal = AbortSignal.any([job.signal, controller.signal, deadline]);
    const reply = await lxRequest(target, signal, job.report).catch(() => undefined);
    if (deadline.aborted) {
      job.timedOut.add(origin);
      job.report?.('timeout');
    }
    if (reply?.statusCode === 403 || reply?.statusCode === 401) job.report?.('blocked');
    if (reply?.statusCode === 429) job.report?.('rate-limit');
    job.requests.complete(key);
    if (this.jobs.has(id) && !controller.signal.aborted && !wc.isDestroyed()) wc.send('lx:reply', id, key, reply);
  }

  run(script: LxScript, signal: AbortSignal, song?: Song, report?: ReportIssue): Promise<string | undefined> {
    if (signal.aborted || this.jobs.size >= 4 || app.commandLine.hasSwitch('no-sandbox')) {
      return Promise.resolve(undefined);
    }
    clearTimeout(this.idle);
    const host = this.host ??= this.createHost();
    const wc = host.view.webContents;
    const id = randomUUID();
    return new Promise(resolve => {
      const scope = new AbortController();
      const abort = () => finish();
      const finish = (result?: string) => {
        const job = this.jobs.get(id);
        if (!job) return;
        this.jobs.delete(id);
        signal.removeEventListener('abort', abort);
        scope.abort();
        job.pending?.resolve();
        job.requests.cancelPending();
        if (!wc.isDestroyed()) wc.send('lx:stop', id);
        if (!this.jobs.size) this.idle = setTimeout(() => this.dispose(), 60_000);
        resolve(result);
      };
      this.jobs.set(id, { finish, started: false, song, report, signal: scope.signal, requests: new LxRequests(), timedOut: new Set() });
      signal.addEventListener('abort', abort, { once: true });
      void host.ready.then(() => {
        if (this.jobs.has(id)) wc.send('lx:run', id, script.info, script.source);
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
