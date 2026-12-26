import { sourceError, type ReportIssue } from '../shared/source-diagnostics.js';
import { searchCatalog } from '../shared/kuwo-direct.js';
import { SourceCircuit } from '../shared/source-circuit.js';
import { openPublicHttps, publicHttpsUrl } from './public-https.js';

const limit = 256 * 1024;
const circuit = new SourceCircuit<string>();
const maxParams = 64;
const privateField = /^(?:user|userid|uid|username|account|session|sessionid|passwd|password|auth|authorization|cookie|token|accesstoken|refreshtoken|apikey)$/;

export function anonymousUrl(value: unknown): URL | undefined {
  const url = publicHttpsUrl(value);
  if (!url) return;
  for (const [key, param] of url.searchParams) {
    if (!param || param === '0') continue;
    // URLSearchParams has already decoded the key once. Do not accept a
    // second encoding layer or rely on the upstream's nested-key parser.
    const field = key.normalize('NFKC').replace(/[_\s-]/g, '').toLowerCase();
    if (/[%\x00-\x1f\x7f]/.test(field) || field.split(/[.\[\]]/).some(part => privateField.test(part))) return;
  }
  return url;
}

// Validate both sides of the merge. An option must not mask identity fields
// already in the URL, including the second or later value of a repeated key.
export function withLxParams(value: unknown, params: unknown): string | undefined {
  const url = anonymousUrl(value);
  if (!url || url.href.length > 4096) return;
  if (params == null) return url.href;
  try {
    if (typeof params !== 'object' || Array.isArray(params)) return;
    const prototype = Object.getPrototypeOf(params);
    if (prototype !== null && prototype !== Object.prototype) return;
    const keys = Object.keys(params);
    if (keys.length > maxParams) return;
    let remaining = maxParams;
    for (const key of keys) {
      if (!key || key.length > 128 || /[%\x00-\x1f\x7f]/.test(key)) return;
      const property = Object.getOwnPropertyDescriptor(params, key);
      if (!property || !('value' in property)) return;
      const entry: unknown = property.value;
      if (entry == null) continue;
      const items = Array.isArray(entry) ? entry : [entry];
      if (items.length > remaining) return;
      remaining -= items.length;
      for (let index = 0; index < items.length; index++) {
        const item: unknown = items[index];
        if (typeof item !== 'string' && typeof item !== 'boolean' && !Number.isFinite(item)) return;
        const text = String(item);
        if (text.length > 4096 || /[\x00-\x1f\x7f]/.test(text)) return;
        if (index === 0) url.searchParams.set(key, text);
        else url.searchParams.append(key, text);
        if (url.href.length > 4096) return;
      }
    }
    return anonymousUrl(url.href)?.href;
  } catch { return; }
}

// The system proxy may return a synthetic address for a public search.
// Map only first-page music searches to our registered anonymous route.
// Do not forward client identifiers or expand the DNS exception.
export function lxQuery(value: unknown) {
  const url = anonymousUrl(value);
  if (url?.origin === 'https://search.kuwo.cn' && url.pathname === '/r.s') {
    const params = url.searchParams;
    const term = params.get('all')?.trim();
    if (!term || term.length > 300 || /[\x00-\x1f\x7f]/.test(term) ||
        params.get('ft') !== 'music' || (params.get('pn') ?? '0') !== '0') return;
    return searchCatalog(term);
  }
  return url;
}

// Never follow redirects, forward browser state, or expose Set-Cookie to a script.
export async function lxRequest(value: unknown, signal: AbortSignal, report?: ReportIssue) {
  const url = lxQuery(value);
  if (!url) { report?.('blocked'); return; }
  const complete = circuit.begin(url.origin, signal);
  if (!complete) { if (!signal.aborted) report?.('cooldown'); return; }
  try {
    const response = await openPublicHttps(url, { signal, accept: 'application/json, text/plain' });
    try {
      const statusCode = response.statusCode ?? 0;
      const type = response.headers['content-type'] ?? '';
      // Keep throttling in effect even when the error body is invalid or slow.
      if (statusCode === 403 || statusCode === 404 || statusCode === 429 || statusCode >= 500) complete(statusCode);
      if (Number(response.headers['content-length']) > limit || /^(?:audio|image|video)\//i.test(type)) {
        throw new Error('Invalid response');
      }
      const headers: Record<string, string> = { 'content-type': type };
      for (const key of ['content-length', 'content-language', 'cache-control', 'date', 'retry-after']) {
        const header = response.headers[key];
        if (typeof header === 'string') headers[key] = header;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of response) {
        bytes += chunk.length;
        if (bytes > limit) throw new Error('Response too large');
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      complete();
      return { statusCode, headers, body: text };
    } finally { response.destroy(); }
  } catch (error) {
    if (!signal.aborted) report?.(sourceError(error));
    complete(0);
    return;
  }
}
