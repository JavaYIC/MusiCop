const { test } = require('node:test');
const assert = require('node:assert/strict');
const { catalogHighBytes, findPublicRelease, matchPublicRelease, matchesReleaseMedia, releaseKeywords, searchableRelease } = require('../.test-build/shared/other-release.js');

const song = { id: '11', source: 'netease', title: 'Blue', artist: 'Band', album: 'Soundtrack', durationMs: 211453 };
const original = {
  id: 11, name: song.title, dt: song.durationMs, al: { name: song.album }, ar: [{ id: 3, name: song.artist }],
  h: { br: 320000, size: 8458120, vd: -4500 }, l: { br: 128000, size: 3383248, vd: -4600 },
};
const other = { ...original, id: 12, al: { name: 'Another Soundtrack' }, fee: 8, privilege: { pl: 128000 } };

function acousticRows() {
  const track = { ...song, title: 'Blue(Acoustic Ver)', durationMs: 223840 };
  const source = {
    ...original, name: track.title, dt: track.durationMs,
    h: { br: 320000, size: 8955864, vd: -55090 }, m: { br: 192000, size: 5373536, vd: -52497 },
    l: { br: 128000, size: 3582372, vd: -50836 }, sq: { br: 1130000, size: 28254453, vd: -55084 },
  };
  const listing = {
    ...source, id: 17, name: 'Blue - Acoustic Ver', ar: [{ id: 0, name: track.artist }], al: { name: '' },
    m: { ...source.m, vd: -52516 }, l: { ...source.l, vd: -50835 },
    sq: { br: 1009456, size: 28248700, vd: -55084 }, fee: 0, privilege: { pl: 320000 },
  };
  return { track, source, listing };
}

test('an acoustic reissue preserves the label and requires a verified standard file', () => {
  const { track, source, listing } = acousticRows();
  assert.equal(searchableRelease(track), true);
  assert.equal(releaseKeywords(track), 'Band blue Acoustic Ver');
  for (const name of [listing.name, 'Blue（Acoustic Version）', 'Blue – Acoustic Ver.', 'Blue (Acoustic)']) {
    const result = matchPublicRelease(track, [{ ...listing, name }, source], source.h.size);
    assert.equal(result.id, '17');
    const file = { type: 'mp3', br: 128000, time: source.dt, size: source.l.size };
    assert.equal(matchesReleaseMedia(result, file, source.dt), true);
    for (const change of [{ type: 'flac' }, { br: 192000 }, { size: file.size + 1 }, { time: file.time - 1 }]) {
      assert.equal(matchesReleaseMedia(result, { ...file, ...change }, source.dt), false);
    }
  }
  assert.equal(matchPublicRelease(track, [source, listing], source.h.size + 1), undefined);
  assert.equal(matchPublicRelease(track, [source, listing, { ...listing, id: 18 }]), undefined);
  assert.equal(matchPublicRelease({ ...track, title: 'Blue' }, [{ ...source, name: 'Blue' }, listing]), undefined);
});

test('a missing acoustic artist ID cannot mask a different version, recording, artist or denial', () => {
  const { track, source, listing } = acousticRows();
  for (const name of ['Blue', 'Blue (Live)', 'Blue (Instrumental)', 'Blue (Live) - Acoustic Ver',
    'Blue (Acoustic Ver) (Remix)', 'Blue (Acoustic Cover)', 'Green - Acoustic Ver']) {
    assert.equal(findPublicRelease(track, [source, { ...listing, name }]), undefined);
  }
  for (const change of [
    { ar: [{ id: 4, name: track.artist }] }, { ar: [{ name: track.artist }] },
    { ar: [{ id: 0, name: 'Other' }] }, { ar: [...listing.ar, ...listing.ar] }, { al: {} },
    { al: { name: 'Other album' } }, { al: { name: 'Live' }, ar: source.ar }, { dt: source.dt + 1 },
    { fee: 1 }, { fee: 8 }, { noCopyrightRcmd: {} }, { privilege: { pl: 0 } }, { privilege: { pl: 128000 } },
    { h: undefined }, { sq: undefined }, { h: { ...listing.h, vd: listing.h.vd + 1 } },
    { l: { ...listing.l, br: 127999 } }, { m: { ...listing.m, size: listing.m.size + 1 } },
    { l: { ...listing.l, vd: source.l.vd - 21 } }, { m: { ...listing.m, vd: 0 } },
    { sq: { ...listing.sq, vd: listing.sq.vd + 1 } }, { sq: { ...listing.sq, size: listing.sq.size + 90000 } },
    { isrc: 'USABC2400002' },
  ]) {
    assert.equal(matchPublicRelease({ ...track, isrc: 'USABC2400001' }, [source, { ...listing, ...change }]),
      undefined, JSON.stringify(change));
  }
  for (const title of ['Blue (Live) - Acoustic Ver', 'Blue (Remix) (Acoustic)', 'Blue (Live)']) {
    assert.equal(searchableRelease({ ...track, title }), false);
  }
});

test('a deluxe package needs all four encodings and precise publicly playable standard media', () => {
  const m = { br: 192000, size: 5074872, vd: -4550 };
  const sq = { br: 919616, size: 18593441, vd: -41198 };
  const b = { ...other, m, sq };
  for (const album of ['Album (Deluxe)', 'Album (Deluxe Version)', 'Album (Deluxe Edition)']) {
    const a = { ...original, m, sq, al: { name: album } };
    const match = (change, src = a) => matchPublicRelease({ ...song, album: src.al.name }, [src, { ...b, ...change }]);
    const release = match({});
    assert.equal(release.id, '12');
    const media = { type: 'mp3', time: song.durationMs, size: b.l.size, br: 128000 };
    assert.equal(matchesReleaseMedia(release, media, song.durationMs), true);
    for (const change of [{ time: song.durationMs + 1 }, { size: b.l.size - 1 }, { br: 127999 }]) {
      assert.equal(matchesReleaseMedia(release, { ...media, ...change }, song.durationMs), false);
    }
    for (const change of [{ fee: 1 }, { privilege: { pl: 0 } }, { sq: undefined }, { m: undefined },
      { m: { ...m, size: m.size + 1 } }, { sq: { ...sq, size: sq.size + 10 } }, { al: { name: 'Album (Live)' } }]) {
      assert.equal(match(change), undefined);
    }
    assert.equal(match({}, { ...a, al: { name: 'Live ' + album } }), undefined);
    assert.equal(match({}, { ...a, h: undefined }), undefined);
  }
});

test('a uniform catalogue bitrate offset requires four identical sizes and gains and an exact public file', () => {
  const m = { br: 192000, size: 5074872, vd: -4550 };
  const sq = { br: 919616, size: 18593441, vd: -41198 };
  const a = { ...original, m, sq };
  const shift = delta => ({ ...other, h: { ...a.h, br: 320000 + delta },
    m: { ...m, br: 192000 + delta }, l: { ...a.l, br: 128000 + delta }, sq });
  for (const delta of [1, 2, 3]) {
    const b = shift(delta), match = matchPublicRelease(song, [a, b]);
    assert.equal(match.id, '12');
    assert.equal(catalogHighBytes(b), a.h.size);
    const file = { br: b.l.br, time: song.durationMs, size: b.l.size, type: 'mp3' };
    assert.equal(matchesReleaseMedia(match, file, song.durationMs), true);
    for (const change of [{ time: song.durationMs + 1 }, { type: 'm4a' }, { br: 128000 }, { size: b.l.size + 1 }]) {
      assert.equal(matchesReleaseMedia(match, { ...file, ...change }, song.durationMs), false);
    }
    for (const level of ['l', 'm', 'h', 'sq']) {
      assert.equal(findPublicRelease(song, [a, { ...b, [level]: undefined }]), undefined);
      for (const field of ['size', 'br', 'vd']) {
        const edited = { ...b[level], [field]: b[level][field] + 1 };
        assert.equal(findPublicRelease(song, [a, { ...b, [level]: edited }]), undefined);
      }
    }
    assert.equal(findPublicRelease(song, [a, { ...b, privilege: { pl: 0 } }]), undefined);
    assert.equal(catalogHighBytes({ ...b, m: undefined }), undefined);
  }
  for (const delta of [4, -1, 0.5]) {
    assert.equal(findPublicRelease(song, [a, shift(delta)]), undefined);
    assert.equal(catalogHighBytes(shift(delta)), undefined);
  }
});

test('lossless gain drift requires three identical MP3 descriptors and the same lossless file size', () => {
  const m = { br: 192000, size: 5074872, vd: -4550 };
  const sq = { br: 919616, size: 18593441, vd: -41198 };
  const a = { ...original, m, sq }, b = { ...other, m, sq: { ...sq, vd: -41239 } };
  assert.equal(findPublicRelease(song, [a, b]), '12');
  for (const change of [
    { m: undefined }, { m: { ...m, vd: m.vd + 1 } }, { h: { ...a.h, size: a.h.size + 1 } },
    { sq: { ...b.sq, vd: -43000 } }, { sq: { ...b.sq, vd: 0 } }, { sq: { ...b.sq, vd: '-41239' } },
    { sq: { ...b.sq, size: sq.size - 1 } }, { sq: { ...b.sq, br: 999000 } }, { fee: 1 },
  ]) assert.equal(findPublicRelease(song, [a, { ...b, ...change }]), undefined);
});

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
