import { searchCatalog } from '../shared/kuwo-direct.js';
import { SourceCircuit } from '../shared/source-circuit.js';
import { openPublicHttps, publicHttpsUrl } from './public-https.js';

const limit = 256 * 1024;
const circuit = new SourceCircuit<string>();

export function anonymousUrl(value: unknown): URL | undefined {
  const url = publicHttpsUrl(value);
  if (!url) return;
  for (const [key, param] of url.searchParams) {
    if (!param || param === '0') continue;
    const field = key.replace(/[_-]/g, '').toLowerCase();
    if (/^(?:user|userid|uid|username|account|session|sessionid|passwd|password|auth|authorization|cookie|accesstoken|apikey)$/.test(field)) return;
  }
  return url;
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
export async function lxRequest(value: unknown, signal: AbortSignal) {
  const url = lxQuery(value);
  if (!url) return;
  const complete = circuit.begin(url.origin, signal);
  if (!complete) return;
  try {
    const response = await openPublicHttps(url, { signal, accept: 'application/json, text/plain' });
    try {
      const statusCode = response.statusCode ?? 0;
      const type = response.headers['content-type'] ?? '';
      if (Number(response.headers['content-length']) > limit || /^(?:audio|image|video)\//i.test(type)) {
        throw new Error('Invalid response');
      }
      const headers = { 'content-type': type };
      if (statusCode !== 200) {
        complete(statusCode === 403 || statusCode === 404 || statusCode === 429 || statusCode >= 500 ? statusCode : undefined);
        return { statusCode, headers, body: '' };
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
  } catch {
    complete(0);
    return;
  }
}
