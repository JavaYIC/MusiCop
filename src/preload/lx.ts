/// <reference lib="webworker" />
import { ipcRenderer } from 'electron';
import type { PluginInfo } from '../shared/contracts.js';

interface RequestInfo {
  source: 'wy';
  songmid: string;
  name: string;
  singer: string;
  albumName: string;
  interval: string;
}
type Reply = { statusCode: number; headers: Record<string, string>; body: unknown };
type Callback = (error: Error | null, response?: Reply, body?: unknown) => void;
type Handler = (request: { source: 'wy'; action: 'musicUrl'; info: {
  type: string; musicInfo: RequestInfo;
} }) => Promise<string>;

// Serialized into a dedicated worker. Do not reference imports, Electron or
// the parent world here. Each job gets fresh globals and a one-song lifetime.
function bootstrap(info: PluginInfo, rawScript: string, song?: RequestInfo) {
  const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
  const emit = scope.postMessage.bind(scope);
  const callbacks = new Map<number, Callback>();
  let counter = 0;
  let handler: Handler | undefined;
  let initialized = false;
  let playing = false;
  const finish = (result?: string) => emit({ kind: 'done', result });

  scope.onmessage = ({ data }) => {
    const callback = callbacks.get(data.key);
    if (!callback) return;
    callbacks.delete(data.key);
    const reply = data.reply as Reply | undefined;
    if (reply && typeof reply.body === 'string') {
      try { reply.body = JSON.parse(reply.body); } catch { /* text response */ }
    }
    callback(reply ? null : new Error('Request unavailable'), reply, reply?.body);
  };

  const buffer = {
    from(value: string | Uint8Array, format = 'utf8') {
      if (typeof value !== 'string') return new Uint8Array(value);
      if (format === 'base64') return Uint8Array.from(atob(value), c => c.charCodeAt(0));
      if (format === 'hex') return Uint8Array.from(value.match(/[\da-f]{2}/gi) ?? [], v => parseInt(v, 16));
      return new TextEncoder().encode(value);
    },
    bufToString(input: Uint8Array, format = 'utf8') {
      const bytes = new Uint8Array(input);
      if (format === 'hex') return Array.from(bytes, v => v.toString(16).padStart(2, '0')).join('');
      if (format === 'base64') {
        let text = '';
        for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return btoa(text);
      }
      return new TextDecoder().decode(bytes);
    },
  };

  Object.assign(scope, { lx: {
    env: 'desktop', version: '2.0.0',
    currentScriptInfo: { name: info.name, version: info.version, rawScript },
    EVENT_NAMES: { request: 'request', inited: 'inited', updateAlert: 'updateAlert' },
    utils: { buffer, crypto: { randomBytes: (size: number) => crypto.getRandomValues(new Uint8Array(size)) } },
    on(event: string, listener: Handler) {
      if (event === 'request' && typeof listener === 'function') handler = listener;
    },
    async send(event: string, data: { sources?: { wy?: { type: string; actions: string[]; qualitys: string[] } } }) {
      if (event !== 'inited' || initialized) return;
      initialized = true;
      const source = data?.sources?.wy;
      const quality = ['128k', '320k', 'flac', 'flac24bit'].find(v => source?.qualitys?.includes(v));
      if (source?.type !== 'music' || !source.actions?.includes('musicUrl') || !quality) return finish();
      // Allow the script to finish registering handlers before dispatch.
      setTimeout(async () => {
        if (!handler) return finish();
        if (!song) return finish('ready');
        playing = true;
        try {
          const result = await handler({ source: 'wy', action: 'musicUrl', info: { type: quality, musicInfo: song } });
          finish(result);
        } catch { finish(); }
      }, 0);
    },
    request(url: string, options: Record<string, unknown> | undefined, callback: Callback) {
      if (!playing) {
        const timer = setTimeout(() => callback(new Error('Offline initialization')), 0);
        return () => clearTimeout(timer);
      }
      const key = ++counter;
      callbacks.set(key, callback);
      emit({ kind: 'request', key, url, options });
      return () => {
        if (callbacks.delete(key)) emit({ kind: 'abort', key });
      };
    },
  } });
}

const workers = new Map<string, Worker>();
function stop(id: string) {
  workers.get(id)?.terminate();
  workers.delete(id);
}

ipcRenderer.on('lx:stop', (_event, id: string) => stop(id));
ipcRenderer.on('lx:reply', (_event, id: string, key: number, reply?: Reply) => {
  workers.get(id)?.postMessage({ key, reply });
});
ipcRenderer.on('lx:run', (_event, id: string, info: PluginInfo, source: string, song?: RequestInfo) => {
  const done = (result?: string) => {
    stop(id);
    ipcRenderer.send('lx:done', id, result);
  };
  let url: string | undefined;
  try {
    if (!process.sandboxed) return done();
    const args = JSON.stringify([info, source, song]);
    const blob = new Blob(['(', bootstrap.toString(), ')(...', args, ');\n', source], { type: 'text/javascript' });
    url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    workers.set(id, worker);
    worker.onerror = event => { event.preventDefault(); done(); };
    let messages = 0;
    worker.onmessage = ({ data }) => {
      if (workers.get(id) !== worker) return;
      // Allow up to 24 request/cancellation pairs, plus lifecycle messages.
      if (++messages > 56 || !data) return done();
      if (data.kind === 'done') {
        return done(typeof data.result === 'string' && data.result.length <= 4096 ? data.result : undefined);
      }
      if (!Number.isSafeInteger(data.key)) return done();
      if (data.kind === 'abort') return ipcRenderer.send('lx:abort', id, data.key);
      if (data.kind !== 'request' || typeof data.url !== 'string' || data.url.length > 4096) return done();
      const options = data.options ?? {};
      const method = String(options.method ?? 'GET').toUpperCase();
      // Only anonymous reads cross the boundary. Never relay arbitrary headers or bodies.
      if (method !== 'GET' || options.body != null || options.form || options.formData ||
          Object.keys(options.headers ?? {}).some(key => /authorization|cookie|token|api[-_]?key/i.test(key))) {
        return worker.postMessage({ key: data.key });
      }
      ipcRenderer.send('lx:request', id, data.key, data.url, Number(options.timeout));
    };
  } catch { done(); }
  finally { if (url) URL.revokeObjectURL(url); }
});
