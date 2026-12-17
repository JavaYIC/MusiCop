// Run inside the isolated Electron test instance. Responses and credentials
// are generated in memory; the host's real credential store encrypts only a
// disposable fixture in the temporary test profile.
export async function verifyDesktopSession(application) {
  await application.evaluate(async ({ app, safeStorage }) => {
    const requireApp = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { NeteaseProvider } = requireApp('./dist/main/netease.js');
    const assert = process.getBuiltinModule('assert/strict');
    const fs = process.getBuiltinModule('fs/promises');
    const path = process.getBuiltinModule('path');
    const random = process.getBuiltinModule('crypto').randomUUID;
    const file = path.join(app.getPath('userData'), 'session-check.bin');
    const synthetic = random();
    const response = body => ({ status: 200, body });
    const gate = Promise.withResolvers();
    let polling = 0;
    let validating = 0;
    let valid = true;
    const sdk = {
      login_qr_key: async () => response({ code: 200, data: { unikey: random() } }),
      login_qr_create: async () => response({ code: 200, data: {
        qrimg: 'data:image/png;base64,AA==', qrurl: 'https://music.163.com/login',
      } }),
      login_qr_check: async () => {
        polling++;
        await gate.promise;
        return response({ code: 803, cookie: 'MUSIC_U=' + synthetic });
      },
      user_account: async options => {
        validating++;
        assert.ok(options.cookie === 'MUSIC_U=' + synthetic, 'unexpected credential format');
        return response({ code: 200, profile: valid ? { userId: 801, nickname: 'Fixture' } : null });
      },
    };
    const provider = () => new NeteaseProvider(file, () => sdk);
    const first = provider();
    assert.equal(await first.account(), null);
    const pending = await first.qrStart();
    const cancelled = first.qrCheck(pending.sessionId);
    first.qrCancel(pending.sessionId);
    gate.resolve();
    assert.equal((await cancelled).status, 'expired');
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    const session = await first.qrStart();
    const both = await Promise.all([first.qrCheck(session.sessionId), first.qrCheck(session.sessionId)]);
    assert.equal(polling, 2);
    assert.equal(validating, 1);
    assert.ok(both.every(item => item.status === 'confirmed' && item.account.id === '801'));
    assert.ok(!JSON.stringify(both).includes(synthetic), 'a credential reached the renderer reply');
    const bytes = await fs.readFile(file);
    assert.ok(!bytes.includes(synthetic), 'a credential was not encrypted');
    assert.ok((await safeStorage.decryptStringAsync(bytes)).result.includes(synthetic));
    valid = false;
    const second = await first.qrStart();
    await assert.rejects(first.qrCheck(second.sessionId));
    assert.ok((await fs.readFile(file)).equals(bytes), 'invalid login replaced previous session');
    valid = true;
    const restored = provider();
    const accounts = await Promise.all([restored.account(), restored.account()]);
    assert.equal(validating, 3);
    assert.ok(accounts.every(item => item.id === '801'));
    restored.logout();
    assert.equal(await provider().account(), null);
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  });
  console.log('Desktop QR cancellation, concurrent checks, encrypted persistence, restore and sign-out passed with fixture');
}
