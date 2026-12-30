import { kuwoMediaUrl } from '../shared/kuwo-catalog.js';

// Only for media reads. Never treat synthetic DNS as public for arbitrary
// plugin requests. The caller still pins the address and verifies HTTPS.
export function isMediaProxyAddress(address: string, url: URL): boolean {
  if (!/^198\.(?:18|19)\./.test(address) || url.protocol !== 'https:' || url.port ||
      url.username || url.password || url.hash || /%(?:2f|5c|00|0a|0d)/i.test(url.pathname)) return false;
  if (kuwoMediaUrl(url.href)?.href === url.href) return true;
  return /^(?:m|iot)\d{1,3}\.music\.126\.net$/.test(url.hostname) &&
    !url.search && /^\/[^\\?#]+\.mp3$/i.test(url.pathname);
}

// A signature belongs to an official download grant, never an arbitrary stream.
// No other query, host, redirect, or plugin request inherits this permission.
export function isPodcastDownloadUrl(url: URL): boolean {
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
    /^(?:m|iot)\d{1,3}\.music\.126\.net$/.test(url.hostname) &&
    /^\/(?:[a-zA-Z0-9_-]{1,128}\/){1,16}[a-zA-Z0-9_-]{1,128}\.mp3$/.test(url.pathname) &&
    (!url.search || /^\?vuutv=(?:[\w~.,+/=-]|%[0-9a-fA-F]{2}){20,512}$/.test(url.search));
}

export function isPodcastProxyAddress(address: string, url: URL): boolean {
  return /^198\.(?:18|19)\./.test(address) && isPodcastDownloadUrl(url);
}
