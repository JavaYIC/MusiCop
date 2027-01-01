const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm, readFile, writeFile, readdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { PlaybackFailures, readPlaybackCases } = require('../.test-build/main/playback-failures.js');
const { playbackMessages } = require('../.test-build/shared/playback.js');

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'musicop-failures-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, log: new PlaybackFailures(dir), file: path.join(dir, 'playback-failures.json') };
}

test('regression input contains only failed IDs, bounded counts and allowlisted diagnoses', async t => {
  const { dir, log, file } = await fixture(t);
  log.result('42', [], { ok: true, url: 'private' });
  log.record('../invalid', 'network');
  log.record('2', 'private');
  assert.deepEqual(await readdir(dir), []);
  log.result('42', [], { ok: false, code: 'LOGIN_REQUIRED_FOR_FULL_STREAM', message: 'private' });
  log.result('42', [], { ok: false, message: playbackMessages.accountPreview, diagnostics: [
    { source: 'gd', issue: 'timeout', path: 'private' },
    { source: 'lx', issue: 'private' }, { source: 'private', issue: 'no-match' },
  ] });
  log.result('45', 'official', { ok: false, message: 'private' });
  assert.ok(log.saving);
  await log.flush();
  assert.equal((await readFile(file, 'utf8')).includes('private'), false);
  assert.deepEqual(await readPlaybackCases(file), [
    { id: '42', count: 2, reason: 'preview', diagnostics: [{ source: 'gd', issue: 'timeout' }] },
    { id: '45', count: 1, reason: 'media', diagnostics: [] },
  ]);
  const restart = new PlaybackFailures(dir);
  restart.record('42', 'rate-limit');
  await restart.flush();
  assert.equal((await readPlaybackCases(file)).at(-1).count, 3);
  assert.deepEqual(await readdir(dir), ['playback-failures.json']);
});

test('keep 100 recent unique tracks and leave corrupt or future files untouched', async t => {
  const { dir, log, file } = await fixture(t);
  const cases = Array.from({ length: 100 }, (_, i) => ({ id: String(i + 1), reason: 'network', count: 1 }));
  await writeFile(file, JSON.stringify({ version: 1, cases }));
  log.record('101', 'blocked');
  await log.flush();
  const rows = await readPlaybackCases(file);
  assert.equal(rows.length, 100);
  assert.equal(rows[0].id, '2');
  await writeFile(file, '{"version":2}');
  const next = new PlaybackFailures(dir);
  next.record('22', 'unavailable');
  await next.flush();
  assert.equal(await readFile(file, 'utf8'), '{"version":2}');
});
