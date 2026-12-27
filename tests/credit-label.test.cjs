const { test } = require('node:test');
const assert = require('node:assert/strict');
const { neutralCredit } = require('../.test-build/shared/credit-label.js');
const { recordingId, rankedRecordings, verifyRecording } = require('../.test-build/shared/recording.js');

test('credit matches still require the correct performer, time, ISRC, explicit flag and detail identity', () => {
  const song = { title: '房间 (Live)', album: '夜色', artist: '乐队', durationMs: 181000, isrc: 'CNAAA2600001' };
  const row = { song: '房间-Live版', singer: song.artist, album: song.album, rid: 'MUSIC_15', time: '180' };
  assert.equal(recordingId(song, row), row.rid);
  const [match] = rankedRecordings(song, [row]);
  assert.equal(match.basis, 'album');
  assert.equal(verifyRecording(song, { ...row, id: 15 }, match), true);
  assert.equal(verifyRecording(song, { ...row, id: 16 }, match), false);
  for (const bad of [{ singer: '乐队二' }, { time: '179' }, { isrc: 'CNAAA2600002' }, { explicit: 1 },
    { song: '房间' }, { song: '房间-新版' }, { album: '夜色2' }]) {
    assert.equal(recordingId(song, { ...row, ...bad }), undefined);
    assert.equal(verifyRecording(song, { ...row, ...bad }, match), false);
  }
});

test('a collection credit must name the exact shared album', () => {
  for (const title of ['芥兰', '思念若是一首诗']) {
    const credit = title + '-汪苏泷概念创作集《联名2》作品';
    assert.equal(neutralCredit(title, '联名2', credit, '联名2'), true);
    for (const wrong of [credit + ' (Live)', credit.replace('联名2', '联名3'), credit.replace('汪苏泷', '翻唱'),
      credit.replace('作品', '作品混音'), credit.replace('-', '二-')]) {
      assert.equal(neutralCredit(title, '联名2', wrong, '联名2'), false);
    }
    assert.equal(neutralCredit(title, '联名2', credit, '联名1'), false);
  }
});

test('soundtrack punctuation is neutral only with matching series and a specific credit', () => {
  const title = '无一不是你', album = '十万狂花入梦来 影视原声大碟', disc = '《十万狂花入梦来》影视原声大碟';
  const credit = title + '-《十万狂花入梦来》网剧守护曲';
  assert.equal(neutralCredit(title, album, credit, disc), true);
  assert.equal(neutralCredit(title, disc, credit, album), true);
  assert.equal(neutralCredit(title, album, credit.replace('十万', '百万'), disc), false);
  assert.equal(neutralCredit(title, album, credit, disc.replace('十万', '百万')), false);
  assert.equal(neutralCredit(title, album, credit.replace('守护曲', '翻唱版'), disc), false);
  assert.equal(neutralCredit(title, album, credit + ' (Remix)', disc), false);
});

test('theatrical animation credit has a narrow exception for the word 版', () => {
  const credit = '星空-《我心里危险的东西》剧场版动画主题曲';
  assert.equal(neutralCredit('星空', '星空', credit, '星空'), true);
  assert.equal(neutralCredit('星空', '星空', credit, '星空2'), false);
  for (const bad of [credit + '伴奏', credit.replace('剧场版', '新版'), credit.replace('东西', '东西翻唱版')]) {
    assert.equal(neutralCredit('星空', '星空', bad, '星空'), false);
  }
});

test('only one album may have a numbered mini album prefix', () => {
  const album = '3rd Mini Album : Stand Up';
  assert.equal(neutralCredit('Track', album, 'Track', 'Stand Up'), true);
  assert.equal(neutralCredit('Track', 'Stand Up', 'Track', album), true);
  for (const wrong of ['4th Mini Album : Stand Up', 'Stand Up Deluxe', 'Stand', '']) {
    assert.equal(neutralCredit('Track', album, 'Track', wrong), false);
  }
  assert.equal(neutralCredit('Track', album, 'Track (Live)', 'Stand Up'), false);
});

test('both titles must carry the same version, with the same album and no extra qualifiers', () => {
  const check = (a, b, disc = '夜色') => neutralCredit(a, '夜色', b, disc);
  assert.equal(check('房间-新版', '房间 (新版)'), true);
  assert.equal(check('房间（Live版）', '房间-Live'), true);
  assert.equal(check('房间 Live', '房间 (Live版)'), true);
  assert.equal(check('房间 (新版)', '房间-新版', '其他专辑'), false);
  for (const [a, b] of [['房间', '房间 (新版)'], ['房间-新版', '房间'], ['房间 (Live)', '房间-新版'],
    ['房间-新版', '房间 (新版) (Live)'], ['房间 (Live)', '另一个房间 (Live版)'],
    ['房间 (Live)', '房间 (Live 2024)'], ['房间 (Live)', '房间 (Live版) Remix']]) {
    assert.equal(check(a, b), false);
  }
});
