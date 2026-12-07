export function get<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`找不到界面元素 ${id}`);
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
  element.textContent = text ?? '';
  element.hidden = !text;
  element.dataset.tone = error ? 'error' : 'normal';
}

export function errorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const cleaned = error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim();
  return cleaned || fallback;
}
