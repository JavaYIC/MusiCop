// The HTTP response, API envelope and per-track result can disagree.
// A refusal in any layer takes precedence over an apparently usable URL.
export function neteaseRestriction(...codes: unknown[]): { code: number; message: string } | undefined {
  for (const value of codes) {
    const code = typeof value === 'string' && /^\d{3}$/.test(value) ? Number(value) : value;
    switch (code) {
      case 301: case 401:
        return { code, message: '网易云登录已失效，请重新扫码。' };
      case 402: case 403: case 407: case 451:
        return { code, message: '网易云拒绝了本次请求。' };
      case 429:
        return { code, message: '网易云请求过于频繁，请稍后再试。' };
    }
  }
}

export function neteaseCdnUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port || url.hash ||
      !/^(?:[a-z0-9-]+\.)*music\.126\.net$/i.test(url.hostname)) return undefined;
    url.protocol = 'https:';
    return url;
  } catch {
    return undefined;
  }
}

export function officialStream(id: string, rows: unknown[]) {
  for (const entry of rows) {
    if (!entry || typeof entry !== 'object' || !('code' in entry)) continue;
    const denied = neteaseRestriction(entry.code);
    if (denied) return { denied, preview: false };
  }
  const row = rows[0];
  if (rows.length !== 1 || !row || typeof row !== 'object' || Array.isArray(row)) return { preview: false };
  const item = row as Record<string, unknown>;
  const returnedId = Number.isSafeInteger(item.id) ? String(item.id) : item.id;
  if (item.code !== 200 || returnedId !== id || !/^[1-9]\d{0,19}$/.test(id)) return { preview: false };
  if (item.freeTrialInfo || item.preview) return { preview: true };
  return { preview: false, url: neteaseCdnUrl(item.url) };
}
