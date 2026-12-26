import type { IncomingMessage } from 'node:http';
import path from 'node:path';

export const audioTypes: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
};

export const extensionByType = new Map(Object.entries(audioTypes).map(([extension, type]) => [type, extension]));
extensionByType.set('audio/ogg', '.ogg');
extensionByType.set('audio/x-flac', '.flac');
extensionByType.set('audio/x-wav', '.wav');
extensionByType.set('audio/x-m4a', '.m4a');
extensionByType.set('audio/opus', '.opus');
extensionByType.set('application/ogg', '.ogg');

export function audioContentType(res: IncomingMessage, url: URL): string | undefined {
  const header = res.headers['content-type']?.split(';')[0].trim().toLowerCase();
  const detected = header && extensionByType.get(header);
  if (detected) return audioTypes[detected];

  const extension = path.extname(url.pathname).toLowerCase();
  if ((!header || header === 'application/octet-stream') && Object.hasOwn(audioTypes, extension)) {
    return audioTypes[extension];
  }
}
