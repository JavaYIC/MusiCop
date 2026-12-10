declare const __MUSICOP_IOS__: boolean;

async function start(): Promise<void> {
  if (__MUSICOP_IOS__) {
    const { initializeMobile } = await import('../mobile/bootstrap.js');
    await initializeMobile();
  }
  await import('./app.js');
}

void start();
