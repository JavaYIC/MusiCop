declare const __MUSICOP_IOS__: boolean;

async function start(): Promise<void> {
  if (__MUSICOP_IOS__) {
    const { initializeMobile } = await import('../mobile/bootstrap.js');
    await initializeMobile();
  }
  await import('./app.js');
}

void start().catch(() => {
  const zh = /^zh(?:-|$)/i.test(navigator.language);
  const panel = document.createElement('main');
  panel.className = 'startup-error';
  panel.setAttribute('role', 'alert');
  const title = document.createElement('h1');
  title.textContent = zh ? 'MusiCop 未能完成加载' : 'MusiCop couldn’t load';
  const retry = document.createElement('button');
  retry.className = 'primary-button';
  retry.textContent = zh ? '重新加载' : 'Reload';
  retry.addEventListener('click', () => location.reload());
  panel.append(title, retry);
  document.body.replaceChildren(panel);
  retry.focus();
});
