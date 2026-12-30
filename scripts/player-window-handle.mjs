// The Windows page is hosted by a WebContentsView. Electron's
// BrowserWindow.fromWebContents() only covers the other desktop platforms.
export function playerWindow(app) {
  return app.evaluateHandle(({ BaseWindow }) => {
    const player = BaseWindow.getAllWindows().find(win =>
      win.webContents?.getURL().startsWith('app://player/index.html'));
    if (!player) throw Error('Player window not found');
    return player.active ?? player;
  });
}

export async function withPlayerWindow(app, run, arg) {
  const win = await playerWindow(app);
  try {
    return await win.evaluate(run, arg);
  } finally {
    await win.dispose();
  }
}
