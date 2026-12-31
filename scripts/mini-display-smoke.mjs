import assert from 'node:assert/strict';

export async function verifyMiniCorners(page) {
  if (process.platform !== 'win32') return;
  const style = await page.evaluate(() => {
    const shell = document.querySelector('.app-shell');
    const dialog = document.querySelector('#queue-dialog');
    const player = getComputedStyle(document.querySelector('.player'));
    const css = getComputedStyle(shell);
    const size = el => [el.offsetWidth, el.offsetHeight];
    return {
      root: getComputedStyle(document.documentElement).backgroundColor,
      adaptive: !!document.documentElement.dataset.miniLayout,
      radius: css.borderRadius, overflow: css.overflow, shell: size(shell),
      rim: css.backgroundColor, clip: player.clipPath, visibility: player.visibility,
      queue: dialog.open ? {
        size: size(dialog),
        clip: getComputedStyle(dialog).clipPath,
        shadow: getComputedStyle(dialog).boxShadow,
        backdrop: getComputedStyle(dialog, '::backdrop').backgroundColor,
      } : undefined,
    };
  });
  assert.equal(style.root, 'rgba(0, 0, 0, 0)');
  assert.equal(style.radius, style.adaptive ? '8.5px' : '12px');
  assert.equal(style.overflow, 'hidden');
  if (style.adaptive) {
    assert.equal(style.rim, 'rgba(0, 0, 0, 0.25)');
    assert.equal(style.clip, 'inset(1px round 7.5px)');
    assert.equal(style.visibility, style.queue ? 'hidden' : 'visible');
    if (style.queue) assert.equal(style.queue.clip, style.clip);
  }
  if (style.queue) {
    assert.deepEqual(style.queue.size, style.shell);
    assert.equal(style.queue.shadow, 'none');
    assert.equal(style.queue.backdrop, 'rgba(0, 0, 0, 0)');
  }
}

// Drive the normal drag IPC in the isolated test process. Keep the real mouse
// untouched and let Windows handle the actual monitor and DPI transitions.
export async function verifyMiniDisplays(app, page, win) {
  if (process.platform !== 'win32') return;
  const start = await win.evaluate(w => w.getBounds());
  const layout = await page.evaluate(() => document.documentElement.dataset.miniLayout);
  const targets = await app.evaluate(({ screen }, bounds) => {
    const home = screen.getDisplayMatching(bounds);
    if (home.scaleFactor !== 1) return [];
    return screen.getAllDisplays().filter(d => d.scaleFactor !== home.scaleFactor &&
      d.workArea.width >= 450 && d.workArea.height >= 500).map(({ scaleFactor, workArea }) => ({
      x: workArea.x + 150, y: workArea.y + 100, scale: scaleFactor,
    }));
  }, start);
  if (!targets.length) return;
  const command = name => page.evaluate(action => window.music.desktopCommand(action), name);
  const pointer = point => app.evaluate(({ screen }, position) => {
    screen.getCursorScreenPoint = () => position;
  }, point);

  const move = async ({ x, y, scale }) => {
    const from = await win.evaluate(w => w.getBounds());
    await pointer({ x: from.x + 36, y: from.y + 12 });
    await command('cover-move');
    await pointer({ x: x + Math.round(36 / scale), y: y + Math.round(12 / scale) });
    await command('cover-drag');
    await command('cover-release');
    await page.waitForFunction(({ scale, width, height, layout }) => {
      const shell = document.querySelector('.app-shell');
      return Math.abs(devicePixelRatio - scale) < 0.01 &&
        Math.abs(shell.clientWidth - width) <= 2 && Math.abs(shell.clientHeight - height) <= 2 &&
        document.documentElement.dataset.miniLayout === layout;
    }, { scale, width: start.width, height: start.height, layout });
    const [width, height] = await page.locator('#mini-resize').evaluate(el => {
      const box = el.getBoundingClientRect();
      return [box.width, box.height].map(value => Math.round(value * devicePixelRatio));
    });
    assert.deepEqual([width, height], [18, layout === 'strip' ? 12 : 18]);
    if (layout === 'strip') {
      const bounds = await win.evaluate(w => w.getBounds());
      await pointer({ x: bounds.x + bounds.width - 4, y: bounds.y + bounds.height - 4 });
      await command('cover-resize');
      await pointer({ x: bounds.x + bounds.width + 240, y: bounds.y + bounds.height - 4 });
      await command('cover-drag');
      await command('cover-release');
      assert.deepEqual(await win.evaluate(w => w.getBounds()), bounds);
    }
    await verifyMiniCorners(page);
    assert.equal(await win.evaluate(w => w.webContents.getZoomFactor()), 1);
  };

  await app.evaluate(({ screen }) => { globalThis.originalMiniCursor = screen.getCursorScreenPoint; });
  try {
    for (const target of targets) {
      for (let i = 0; i < 2; i++) {
        await move({ ...target, x: target.x + i });
        await move({ ...start, scale: 1 });
        const returned = await win.evaluate(w => w.getBounds());
        assert.deepEqual([returned.width, returned.height], [start.width, start.height]);
      }
    }
  } finally {
    await app.evaluate(({ screen }) => {
      screen.getCursorScreenPoint = globalThis.originalMiniCursor;
      delete globalThis.originalMiniCursor;
    });
  }
  console.log('Mixed-DPI mini player round trips passed:', targets.length * 2);
}
