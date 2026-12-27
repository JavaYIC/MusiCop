const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findPublicRelease } = require('../.test-build/shared/other-release.js');

const song = { id: '11', source: 'netease', title: 'Blue', artist: 'Band', album: 'Soundtrack', durationMs: 211453 };
const original = {
  id: 11, name: song.title, dt: song.durationMs, al: { name: song.album }, ar: [{ id: 3, name: song.artist }],
  h: { br: 320000, size: 8458120, vd: -4500 }, l: { br: 128000, size: 3383248, vd: -4600 },
};
const other = { ...original, id: 12, al: { name: 'Another Soundtrack' }, fee: 8, privilege: { pl: 128000 } };

test('a separate public catalogue listing must share the original recording descriptors', () => {
  assert.equal(findPublicRelease(song, [other, original]), '12');
  assert.equal(findPublicRelease(song, [original, other]), '12');
  assert.equal(findPublicRelease(song, [original, { ...other, fee: 0 }]), '12');
  assert.equal(findPublicRelease(song, [other]), undefined);
  assert.equal(findPublicRelease(song, [original, { ...other, id: 11 }]), undefined);
  assert.equal(findPublicRelease({ ...song, album: 'Unrelated' }, [original, other]), undefined);
  assert.equal(findPublicRelease({ ...song, source: 'plugin' }, [original, other]), undefined);
});

test('another release rejects editions, missing rights, conflicting artists, timing, ISRC and encoding data', () => {
  for (const change of [
    { fee: 1 }, { fee: 4 }, { fee: undefined }, { privilege: undefined }, { privilege: { pl: 0 } },
    { noCopyrightRcmd: {} }, { ar: [{ id: 4, name: 'Band' }] }, { ar: [{ name: 'Band' }] },
    { al: { name: 'Acoustic' } }, { name: 'Blue (Live)' }, { dt: song.durationMs + 1 },
    { h: undefined }, { l: { ...other.l, size: other.l.size + 1 } }, { l: { ...other.l, vd: 5 } },
    { l: { ...other.l, br: other.h.br } }, { isrc: 'USABC2400001' },
  ]) {
    const input = { ...song, isrc: 'USABC2400002' };
    assert.equal(findPublicRelease(input, [original, { ...other, ...change }]), undefined, JSON.stringify(change));
  }
  const originalEdit = { ...original, name: 'Blue (Live)' };
  assert.equal(findPublicRelease({ ...song, title: originalEdit.name },
    [originalEdit, { ...other, name: originalEdit.name }]), undefined);
  const duplicate = { ...original, h: original.l };
  assert.equal(findPublicRelease(song, [duplicate, { ...other, h: other.l }]), undefined);
  const third = { ...original, sq: { br: 900000, size: 23788463, vd: -4400 } };
  assert.equal(findPublicRelease(song, [third, { ...other, sq: { ...third.sq, vd: -4499 } }]), undefined);
});
