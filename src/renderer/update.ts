import type { RendererMusicApi, UpdateState } from '../shared/contracts.js';
import { errorMessage, get } from './dom.js';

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
      button.textContent = percent === 100 ? '正在安装…' : `下载中 ${percent}%`;
      button.title = `正在升级到 ${state.version}`;
    } else {
      button.textContent = installing ? '正在准备…' : '升级并重启';
      button.title = state.kind === 'unavailable' ? '' : `升级到 ${state.version} 并重启`;
    }
  }

  function accept(next: UpdateState): void {
    const previous = state;
    state = next;
    render();
    if (next.kind === 'error') {
      const feedback = `升级失败。${next.message}`;
      if (status.textContent !== feedback) {
        status.textContent = feedback;
        notify(next.message);
      }
    } else if (next.kind === 'downloading' && previous.kind !== 'downloading') {
      status.textContent = `正在下载 ${next.version}。`;
    } else if (next.kind === 'available' && previous.kind !== 'available') {
      status.textContent = `${next.version} 可以升级。`;
    } else if (next.kind === 'unavailable') {
      status.textContent = '';
    }
  }

  const unsubscribe = api.onUpdateStatus(next => {
    revision += 1;
    accept(next);
  });
  window.addEventListener('pagehide', unsubscribe, { once: true });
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
    status.textContent = '正在准备升级。';
    render();
    try {
      const next = await api.installUpdate();
      if (revision === requestedAt) accept(next);
    } catch (error) {
      const text = errorMessage(error, '升级失败，请重试。');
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
