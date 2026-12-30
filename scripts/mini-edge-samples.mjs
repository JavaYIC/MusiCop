import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Opt in on a visible Windows desktop. Check both an opaque player and the
// surface directly behind it, without capturing a desktop or moving the cursor.
export async function sampleMiniEdges(app, win, probe, scale) {
  const player = await win.evaluate(w => ({
    id: w.id, native: String(w.getNativeWindowHandle().readUInt32LE()), opacity: w.getOpacity(),
  }));
  for (const color of ['#f2f2f2', '#255654']) {
    const backing = await app.evaluate(async ({ BaseWindow, BrowserWindow }, { id, color }) => {
      const target = BaseWindow.fromId(id);
      const { x, y, width, height } = target.getBounds();
      const plate = new BrowserWindow({
        show: false, focusable: false, alwaysOnTop: true, skipTaskbar: true,
        frame: false, thickFrame: false, backgroundColor: color, backgroundMaterial: 'none',
        x: x - 112, y: y - 2, width: width + 224, height: height + 120,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      try {
        await plate.loadURL('data:text/html,' + encodeURIComponent('<body style="background:' + color + '">'));
        plate.setOpacity(1);
        plate.showInactive();
        target.setOpacity(1);
        target.moveTop();
        return { id: plate.id, native: String(plate.getNativeWindowHandle().readUInt32LE()) };
      } catch (error) {
        plate.destroy();
        throw error;
      }
    }, { ...player, color });
    try {
      await delay(160);
      const rgb = parseInt(color.slice(1), 16);
      const bgr = (rgb >> 16) | (rgb & 0xff00) | ((rgb & 255) << 16);
      const info = execFileSync(probe, [player.native, backing.native, 'pixels', String(bgr)],
        { windowsHide: true, timeout: 10000, encoding: 'utf8' });
      console.log('Composited mini edges', scale, color, info.trim());
    } finally {
      await app.evaluate(({ BaseWindow }, { player, backing }) => {
        BaseWindow.fromId(player.id)?.setOpacity(player.opacity);
        BaseWindow.fromId(backing.id)?.destroy();
      }, { player, backing });
    }
  }
}
