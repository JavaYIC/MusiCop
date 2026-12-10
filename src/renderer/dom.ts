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

export function artwork(className: string, text: string, url?: string): HTMLSpanElement {
  const element = document.createElement('span');
  element.className = className;
  element.setAttribute('aria-hidden', 'true');
  element.textContent = text;
  if (url) {
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    setImage(image, url);
    element.append(image);
  }
  return element;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const wholeSeconds = Math.floor(seconds);
  return `${Math.floor(wholeSeconds / 60)}:${String(wholeSeconds % 60).padStart(2, '0')}`;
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
