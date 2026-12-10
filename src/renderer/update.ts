import type { RendererMusicApi, UpdateState } from '../shared/contracts.js';
import { errorMessage, get } from './dom.js';
import { clearLocalization, localize, localizeAttribute, onLanguageChange, t, translateApiMessage } from './i18n.js';

export function mountUpdater(api: RendererMusicApi, notify: (text: string) => void): void {
  if (typeof api.onUpdateStatus !== 'function' || typeof api.updateStatus !== 'function' || typeof api.installUpdate !== 'function') return;
  const button = get<HTMLButtonElement>('app-update');
  const status = get('app-update-status');
  let state: UpdateState = { kind: 'unavailable' };
  let revision = 0;
  let installing = false;

  function render(): void {
    button.hidden = state.kind === 'unavailable';
    const busy = installing || state.kind === 'downloading';
    button.disabled = busy;
    button.setAttribute('aria-busy', String(busy));
    button.dataset.updateState = state.kind;
    if (state.kind === 'downloading') {
      const percent = Number.isFinite(state.percent) ? Math.min(100, Math.max(0, Math.floor(state.percent))) : 0;
      localize(button, percent === 100 ? 'update.installing' : 'update.downloadingPercent', { percent });
      localizeAttribute(button, 'title', 'update.upgradingTo', { version: state.version });
    } else {
      localize(button, installing ? 'update.preparing' : 'update.restart');
      if (state.kind === 'unavailable') {
        clearLocalization(button, 'title');
        button.removeAttribute('title');
      } else localizeAttribute(button, 'title', 'update.installVersion', { version: state.version });
    }
  }

  function accept(next: UpdateState): void {
    const previous = state;
    state = next;
    render();
    if (next.kind === 'error') {
      const message = translateApiMessage(next.message, t('update.failed'));
      const feedback = t('update.failedWithDetail', { message });
      if (status.textContent !== feedback) {
        localize(status, 'update.failedWithDetail', { message });
        notify(message);
      }
    } else if (next.kind === 'downloading' && previous.kind !== 'downloading') {
      localize(status, 'update.downloading', { version: next.version });
    } else if (next.kind === 'available' && previous.kind !== 'available') {
      localize(status, 'update.available', { version: next.version });
    } else if (next.kind === 'unavailable') {
      clearLocalization(status);
      status.textContent = '';
    }
  }

  const unsubscribe = api.onUpdateStatus(next => {
    revision += 1;
    accept(next);
  });
  window.addEventListener('pagehide', unsubscribe, { once: true });
  const disconnectLanguage = onLanguageChange(() => {
    if (state.kind === 'error') localize(status, 'update.failedWithDetail', {
      message: translateApiMessage(state.message, t('update.failed')),
    });
  });
  window.addEventListener('pagehide', disconnectLanguage, { once: true });
  const initialRevision = revision;
  void api.updateStatus().then(next => {
    if (revision === initialRevision) accept(next);
  }).catch(() => {});

  button.addEventListener('click', async () => {
    const current = state;
    if (installing || (current.kind !== 'available' && current.kind !== 'error')) return;
    const version = current.version;
    const requestedAt = revision;
    installing = true;
    localize(status, 'update.preparingUpdate');
    render();
    try {
      const next = await api.installUpdate();
      if (revision === requestedAt) accept(next);
    } catch (error) {
      const text = errorMessage(error, t('update.failed'));
      if (revision === requestedAt || state.kind === 'downloading' || (state.kind === 'available' && state.version === version)) {
        accept({ kind: 'error', version, message: text });
      } else if (state.kind !== 'error') {
        notify(text);
      }
    } finally {
      installing = false;
      render();
    }
  });
}
