import { lookup } from 'node:dns/promises';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import { isKuwoRequest } from '../shared/kuwo-direct.js';
import { chartCatalogUrl } from '../shared/charts.js';
import { discoveryUrl, type DiscoveryQuery } from '../shared/discovery.js';
import { isLxCatalogQuery } from './lx-catalog.js';
import { isMediaProxyAddress, isPodcastProxyAddress } from './media-proxy.js';
import { FISH_ENDPOINTS } from '../shared/fish.js';
import { gdQuery } from '../shared/gd.js';
import { kuwoMediaUrl, kuwoQuery } from '../shared/kuwo.js';

export function publicHttpsUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 4096 || !/^https:\/\//i.test(value) ||
      /[\s\\#\u0000-\u001f\u007f]/u.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return undefined;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i.test(url.hostname)) {
      return undefined;
    }
    if (/\.(?:local|localhost|internal|invalid|test|example|lan|home|onion|intranet|arpa)$/i.test(url.hostname)) {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

function isPublicIpv4(address: string): boolean {
  const [a, b, c] = address.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2) || b === 88 && c === 99)) return false;
  if (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

export function isBuiltInProxyAddress(address: string, url: URL, chartCatalog = false, discovery?: DiscoveryQuery): boolean {
  // Some local HTTP proxies issue benchmark-range DNS answers for public sites.
  // This exception covers only fixed built-in provider routes with normal TLS validation.
  if (!/^198\.(?:18|19)\./.test(address)) return false;
  if (chartCatalog && url.href === chartCatalogUrl) return true;
  if (discovery && url.href === discoveryUrl(discovery).href) return true;
  if (isKuwoRequest(url) || isLxCatalogQuery(url)) return true;
  if (isBackupQuery(url)) return true;
  if (url.hostname !== 'incompetech.com' || url.search) return false;
  return url.pathname === '/music/royalty-free/pieces.json' ||
    /^\/music\/royalty-free\/mp3-royaltyfree\/[^/]+\.mp3$/i.test(url.pathname);
}

function isBackupQuery(url: URL): boolean {
  if (url.hostname === 'music-api.gdstudio.xyz') {
    const id = url.searchParams.get('id') ?? '';
    return /^\d{1,20}$/.test(id) && url.href === gdQuery(id).href;
  }
  if (url.hostname === 'oiapi.net') {
    const title = url.searchParams.get('msg');
    const rank = url.searchParams.get('n');
    if (!title?.trim() || title.length > 200 || /[\x00-\x1f\x7f]/.test(title) ||
        (rank !== null && !/^(?:[1-9]|1\d|20)$/.test(rank))) return false;
    const quality = url.searchParams.get('br') === '2' ? 2 : 3;
    return url.href === kuwoQuery(title, rank === null ? undefined : Number(rank), url.searchParams.has('num'), quality).href;
  }
  if (FISH_ENDPOINTS.some((endpoint) => endpoint === url.origin + url.pathname)) {
    const params = url.searchParams;
    return params.size === 3 && params.get('type') === 'json' &&
      params.get('level') === 'standard' && /^\d{1,20}$/.test(params.get('id') ?? '');
  }
  return false;
}

// A normal HTTPS agent keys sockets by origin, not the address pinned by
// lookup. Rotate the pool on DNS changes without interrupting active reads.
const pools = new Map<string, { address: string; agent: https.Agent }>();
const mediaPools = new Map<string, { address: string; agent: https.Agent }>();

// Only the built-in reader opts into the media pool. A completed tail
// request may provide a warm socket for a subsequent startup or seek.
// Eviction drops the reference only: never interrupt an active song.
function mediaAgent(url: URL, address: string): https.Agent | false {
  if (kuwoMediaUrl(url.href)?.href !== url.href) return false;
  const key = url.hostname;
  const previous = mediaPools.get(key);
  mediaPools.delete(key);
  const pool = previous?.address === address ? previous : {
    address, agent: new https.Agent({ keepAlive: true, maxFreeSockets: 2, timeout: 15_000 }),
  };
  mediaPools.set(key, pool);
  if (mediaPools.size > 4) mediaPools.delete(mediaPools.keys().next().value!);
  return pool.agent;
}

function backupAgent(url: URL, address: string): https.Agent | false {
  // Direct catalogue and detail requests use different fixed hosts. Only
  // their canonical public queries may reuse a socket, never the media URL.
  if (!isBackupQuery(url) && !isKuwoRequest(url)) return false;
  const pool = pools.get(url.hostname);
  if (pool?.address === address) return pool.agent;
  const agent = new https.Agent({ keepAlive: true, maxFreeSockets: 2, timeout: 30_000 });
  pools.set(url.hostname, { address, agent });
  return agent;
}

function withAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

export async function openPublicHttps(
  input: URL,
  options: { signal?: AbortSignal; accept?: string; media?: boolean; range?: string; backup?: boolean; chartCatalog?: boolean; discovery?: DiscoveryQuery; podcastDownload?: boolean } = {},
): Promise<IncomingMessage> {
  const url = publicHttpsUrl(input.href);
  if (!url) throw new Error('非有效的公网 HTTPS 地址');

  const connectionDeadline = AbortSignal.timeout(10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, connectionDeadline]) : connectionDeadline;
  const addresses = await withAbort(lookup(url.hostname, { all: true, family: 4 }), signal);
  const address = addresses[0]?.address;
  if (!address || addresses.some(({ address: ip }) => !isPublicIpv4(ip) && !isBuiltInProxyAddress(ip, url, options.chartCatalog, options.discovery) &&
      !(options.media && isMediaProxyAddress(ip, url)) &&
      !(options.podcastDownload && isPodcastProxyAddress(ip, url)))) {
    throw Object.assign(new Error('音源地址解析到了受限制的网络'), { code: 'ERR_RESTRICTED_ADDRESS' });
  }
  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Accept: options.accept ?? 'audio/*, application/octet-stream' };
    if (options.range) headers.Range = options.range;
    const request = https.get(url, {
      family: 4,
      agent: options.backup ? (options.media ? mediaAgent(url, address) : backupAgent(url, address)) : false,
      headers,
      lookup: (_hostname, _lookupOptions, callback) => callback(null, address, 4),
    }, (response) => {
      connectionDeadline.removeEventListener('abort', abortConnection);
      response.once('close', () => options.signal?.removeEventListener('abort', abortRequest));
      resolve(response);
    });
    const abortConnection = () => request.destroy(new Error('连接超时'));
    const abortRequest = () => request.destroy(new Error('请求已取消'));
    connectionDeadline.addEventListener('abort', abortConnection, { once: true });
    options.signal?.addEventListener('abort', abortRequest, { once: true });
    request.on('error', reject);
    request.on('close', () => {
      connectionDeadline.removeEventListener('abort', abortConnection);
      options.signal?.removeEventListener('abort', abortRequest);
    });
    request.setTimeout(15_000, () => request.destroy(new Error('响应超时')));
  });
}

export async function readPublicJson(
  url: URL,
  { maxBytes = 64 * 1024, timeoutMs = 6_000, signal: cancel, backup = false, chartCatalog = false, discovery }:
    { maxBytes?: number; timeoutMs?: number; signal?: AbortSignal; backup?: boolean; chartCatalog?: boolean; discovery?: DiscoveryQuery } = {},
): Promise<{ status: number; data?: unknown }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  const response = await openPublicHttps(url, { signal, accept: 'application/json', backup, chartCatalog, discovery });
  const status = response.statusCode ?? 0;
  try {
    if (status !== 200) return { status };
    if (Number(response.headers['content-length']) > maxBytes) throw new Error('音源响应过大');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      const data = Buffer.from(chunk);
      size += data.length;
      if (size > maxBytes) throw new Error('音源响应过大');
      chunks.push(data);
    }
    return { status, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown };
  } finally {
    response.destroy();
  }
}
