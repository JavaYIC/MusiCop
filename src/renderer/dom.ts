import type { Song } from '../shared/contracts.js';
import { clearLocalization, localize, translateApiMessage, type MessageKey, type MessageParams } from './i18n.js';

export function get<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing interface element: ${id}`);
  return element as T;
}

export function setImage(image: HTMLImageElement, url?: string): void {
  image.hidden = !url;
  image.onerror = () => { image.hidden = true; };
  if (url) image.src = url;
  else image.removeAttribute('src');
}

export function coverFor(song?: Song): string | undefined {
  if (song?.source === 'local' && /^[a-f0-9]{64}$/.test(song.id)) return 'app://player/library-art/' + song.id;
  if (song?.source === 'demo' && /^(morning|shore|lantern)$/.test(song.id)) return './demo-' + song.id + '.webp';
  return song?.cover;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const time = String(wholeSeconds % 60).padStart(2, '0');
  if (minutes < 60) return `${minutes}:${time}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${time}`;
}

export function message(element: HTMLElement, text?: string, error = false): void {
  clearLocalization(element);
  element.textContent = text ?? '';
  element.hidden = !text;
  element.dataset.tone = error ? 'error' : 'normal';
}

export function localizedMessage(element: HTMLElement, key: MessageKey, params?: MessageParams, error = false): void {
  localize(element, key, params);
  element.hidden = false;
  element.dataset.tone = error ? 'error' : 'normal';
}

export function errorDetail(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim()
    : '';
}

export function errorMessage(error: unknown, fallback: string): string {
  const detail = errorDetail(error);
  return detail ? translateApiMessage(detail, fallback) : fallback;
}
