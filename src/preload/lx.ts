/// <reference lib="webworker" />
import { ipcRenderer } from 'electron';
import type { PluginInfo } from '../shared/contracts.js';

import type { LxOffers, LxPlay } from '../main/lx-playback.js';

type Reply = { statusCode: number; headers: Record<string, string>; body: unknown };
type Callback = (error: Error | null, response?: Reply, body?: unknown) => void;
type Handler = (request: LxPlay) => Promise<unknown>;
type Declaration = { type: string; actions: string[]; qualitys?: string[]; qualities?: string[] };

// Serialized into a dedicated worker. Do not reference imports, Electron or
// the parent world here. Each job gets fresh globals and a one-song lifetime.
function bootstrap(info: PluginInfo, rawScript: string) {
  const scope = globalThis as unknown as DedicatedWorkerGlobalScope;
  const emit = scope.postMessage.bind(scope);
  const callbacks = new Map<number, Callback>();
  let counter = 0;
  let handler: Handler | undefined;
  let initialized = false;
  let playing = false;
  const media = (value: unknown, depth = 0): string | undefined => {
    if (typeof value === 'string') return value.length <= 4096 ? value : undefined;
    if (depth >= 2 || !value || typeof value !== 'object') return;
    const { url, data } = value as { url?: unknown; data?: unknown };
    return media(url, depth + 1) || media(data, depth + 1);
  };

  scope.onmessage = async ({ data }) => {
    if (data.kind === 'play') {
      if (!handler || playing) return;
      playing = true;
      let result: string | undefined;
      try { result = media(await handler(data.play)); } catch { /* allow the next platform */ }
      playing = false;
      callbacks.clear();
      emit({ kind: 'result', turn: data.turn, result });
      return;
    }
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
    async send(event: string, data: { sources?: Partial<Record<keyof LxOffers, Declaration>> }) {
      if (event !== 'inited' || initialized) return;
      initialized = true;
      const offers: LxOffers = {};
      for (const platform of ['wy', 'kw', 'tx'] as const) {
        const source = data?.sources?.[platform];
        const labels = source?.qualitys ?? source?.qualities;
        if (source?.type !== 'music' || !source.actions?.includes('musicUrl') || !Array.isArray(labels)) continue;
        offers[platform] = labels.filter(label => typeof label === 'string' && label.length <= 24).slice(0, 16);
      }
      // Allow a synchronous handler registration after send().
      setTimeout(() => emit(handler ? { kind: 'ready', offers } : { kind: 'failed' }), 0);
    },
    request(url: string, options: Record<string, unknown> | Callback | undefined, callback?: Callback) {
      if (typeof options === 'function') { callback = options; options = undefined; }
      const notify = callback;
      if (!notify) return () => {};
      if (!playing) {
        const timer = setTimeout(() => notify(new Error('Offline initialization')), 0);
        return () => clearTimeout(timer);
      }
      const key = ++counter;
      callbacks.set(key, notify);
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

ipcRenderer.on('lx:play', (_event, id: string, turn: number, play: LxPlay) => {
  workers.get(id)?.postMessage({ kind: 'play', turn, play });
});
ipcRenderer.on('lx:stop', (_event, id: string) => stop(id));
ipcRenderer.on('lx:reply', (_event, id: string, key: number, reply?: Reply) => {
  workers.get(id)?.postMessage({ key, reply });
});
ipcRenderer.on('lx:run', (_event, id: string, info: PluginInfo, source: string) => {
  const done = () => {
    stop(id);
    ipcRenderer.send('lx:failed', id);
  };
  let url: string | undefined;
  try {
    if (!process.sandboxed) return done();
    const args = JSON.stringify([info, source]);
    const blob = new Blob(['(', bootstrap.toString(), ')(...', args, ');\n', source], { type: 'text/javascript' });
    url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    workers.set(id, worker);
    worker.onerror = event => { event.preventDefault(); done(); };
    let messages = 0;
    worker.onmessage = ({ data }) => {
      if (workers.get(id) !== worker) return;
      // Allow up to 64 request/cancellation pairs, plus lifecycle messages.
      if (++messages > 136 || !data) return done();
      if (data.kind === 'ready') {
        const offers: LxOffers = {};
        for (const source of ['wy', 'kw', 'tx'] as const) {
          const list: unknown = data.offers?.[source];
          if (Array.isArray(list) && list.length <= 16 && list.every(v => typeof v === 'string' && v.length <= 24)) {
            offers[source] = list;
          }
        }
        return ipcRenderer.send('lx:ready', id, offers);
      }
      if (data.kind === 'result' && Number.isSafeInteger(data.turn)) {
        const url = typeof data.result === 'string' && data.result.length <= 4096 ? data.result : undefined;
        return ipcRenderer.send('lx:result', id, data.turn, url);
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
      try {
        const params = options.params;
        if (params != null && (typeof params !== 'object' || Array.isArray(params) ||
            Object.keys(params).length > 64 || JSON.stringify(params).length > 8192)) {
          return worker.postMessage({ key: data.key });
        }
        ipcRenderer.send('lx:request', id, data.key, data.url, Number(options.timeout), params);
      } catch { worker.postMessage({ key: data.key }); }
    };
  } catch { done(); }
  finally { if (url) URL.revokeObjectURL(url); }
});
