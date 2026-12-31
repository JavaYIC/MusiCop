import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';

// Each case starts a new process under the caller's disposable test profile.
export async function verifyDamagedProfiles({ root, project, executablePath, audit, errors }) {
  const broken = '{"library":{"liked":[';
  for (const recovery of [false, true]) {
    const profile = path.join(root, recovery ? 'restore-case' : 'readonly-case');
    const file = path.join(profile, 'ui-state.json');
    await mkdir(profile);
    await writeFile(file, broken, { flag: 'wx' });
    if (recovery) await writeFile(file + '.bak', JSON.stringify({
      appearance: { theme: 'dark' }, library: { lists: [{ id: 'old', name: 'Retained playlist' }] },
    }), { flag: 'wx' });
    const app = await _electron.launch({
      executablePath,
      args: [...(executablePath ? [] : [project]), '--user-data-dir=' + profile, '--mute-audio', '--lang=zh-CN'],
    });
    let closed = false;
    try {
      const page = await app.firstWindow();
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(9000);
      await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
      assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
      const mode = await page.evaluate(async () => (await window.music.uiState()).storageStatus);
      assert.equal(mode, recovery ? 'recovered' : 'unavailable');
      if (recovery) {
        await page.locator('#sidebar-local-playlists').getByText('Retained playlist').waitFor();
        assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
      } else {
        await page.locator('#storage-warning').waitFor();
        assert.ok(await page.locator('#retry-storage').isHidden());
      }
      await audit.run(page, 'storage-' + mode, errors);
      await page.locator('#search-results .row-favorite').first().click();
      const closeCheck = await app.evaluateHandle(({ dialog }) => {
        const prompts = [];
        dialog.showMessageBox = async (_owner, options) => {
          prompts.push([options.defaultId, options.cancelId]);
          return { response: prompts.length === 1 ? 0 : 1 };
        };
        return prompts;
      });
      if (!recovery) {
        await (await app.browserWindow(page)).evaluate(win => win.close());
        await closeCheck.evaluate(async prompts => {
          for (let i = 0; !prompts.length && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 40));
        });
        assert.deepEqual(await closeCheck.jsonValue(), [[0, 0]]);
        assert.ok(await page.locator('#storage-warning').isVisible());
      }
      const exit = process.platform === 'darwin' ? page.waitForEvent('close') : app.waitForEvent('close');
      await (await app.browserWindow(page)).evaluate(win => win.close());
      await exit;
      closed = process.platform !== 'darwin';
      const raw = await readFile(file, 'utf8');
      if (recovery) {
        const saved = JSON.parse(raw);
        assert.equal(saved.library.lists[0].name, 'Retained playlist');
        assert.equal(saved.library.liked[0].song.id, 'morning');
        const original = (await readdir(profile)).find(name => name.startsWith('ui-state.json.damaged-'));
        assert.ok(original);
        assert.equal(await readFile(path.join(profile, original), 'utf8'), broken);
      } else {
        assert.equal(raw, broken);
      }
    } finally {
      if (!closed) await app.close();
    }
  }
  console.log('Damaged profile read-only warning, cancelled exit, backup recovery and original preservation passed');
}
