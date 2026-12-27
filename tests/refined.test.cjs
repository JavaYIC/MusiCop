const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  fields, sections, stageDefaults, stageSettings, stagePatch, normalizeStage, visibleField, fontStack, fontNames,
} = require('../.test-build/shared/refined.js');
const { normalizeAppearance, appearanceSnapshot } = require('../.test-build/shared/ui-state.js');

test('only the split player centers a cover by default and keeps explicit choices', () => {
  const align = input => {
    const s = stageSettings(normalizeAppearance(input));
    return [s['horizontal-align'], s['vertical-align']];
  };
  assert.deepEqual(align({ playerDisplay: 'both' }), ['center', 'middle']);
  assert.deepEqual(align({ playerDisplay: 'cover' }), ['left', 'bottom']);
  assert.deepEqual(align({ playerDisplay: 'both', refined: { 'horizontal-align': 'left' } }), ['left', 'middle']);
  assert.deepEqual(align({ playerDisplay: 'both', refined: { 'vertical-align': 'bottom' } }), ['center', 'bottom']);
});

test('explicit system colors stay independent from the previous follow-app preference', () => {
  const old = normalizeAppearance({ theme: 'dark', playerTheme: 'app' });
  assert.equal(old.playerTheme, 'app');
  const system = appearanceSnapshot({ ...old, ...stagePatch(old, 'color-scheme', 'auto') });
  assert.equal(system.playerTheme, 'system');
  assert.equal(stageSettings(system)['color-scheme'], 'auto');
  assert.equal(system.theme, 'dark');
});

test('RefinedNowPlaying 2.19.5 has eight sections, 51 unique controls and 40 initially visible', () => {
  assert.deepEqual(sections.map(s => s[1]), ['外观', '封面', '背景', '歌词', '字体', '杂项', '实验', '关于']);
  assert.equal(fields.length, 51);
  assert.equal(new Set(fields.map(f => f.key)).size, 51);
  assert.equal(fields.filter(f => visibleField(f.key, stageDefaults)).length, 40);
  for (const f of fields) {
    assert.equal(f.initial, stageDefaults[f.key]);
    assert.ok(sections.some(s => s[0] === f.group));
    if (f.type === 'select') assert.ok(f.options.some(([v]) => v === f.initial));
  }
});

test('every persistent control survives the same strict snapshot as the desktop and mobile profiles', () => {
  for (const field of fields) {
    const prior = normalizeAppearance({ theme: 'dark', desktopOffsetMs: 700, hiddenNav: ['recent'] });
    const next = field.type === 'toggle' ? !field.initial : field.type === 'select' ? field.options.at(-1)[0] :
      field.type === 'font' ? 'MiSans, Arial' : field.max;
    const saved = appearanceSnapshot({ ...prior, ...stagePatch(prior, field.key, next) });
    const restored = normalizeAppearance(JSON.parse(JSON.stringify(saved)));
    assert.equal(stageSettings(restored)[field.key], field.key === 'presentation-mode' ? false : next, field.key);
    assert.equal(restored.desktopOffsetMs, 700);
    assert.equal(restored.theme, 'dark');
    assert.deepEqual(restored.hiddenNav, ['recent']);
  }
});

test('existing layout and theme remain authoritative and glow and shadow never overlap', () => {
  let a = normalizeAppearance({ playerDisplay: 'cover', playerTheme: 'dark', coverTone: 'soft', lyricShadow: true });
  assert.equal(a.refined, undefined);
  assert.equal(stageSettings(a)['exclusive-modes'], 'song-info-only');
  assert.equal(stageSettings(a)['color-scheme'], 'dark');
  assert.equal(stageSettings(a)['accent-color-variant'], 'secondary');
  a = { ...a, ...stagePatch(a, 'text-glow', true) };
  assert.equal(a.lyricShadow, false);
  assert.equal(stageSettings(a)['text-glow'], true);
  a = { ...a, ...stagePatch(a, 'text-shadow', true) };
  assert.equal(stageSettings(a)['text-glow'], false);
  assert.equal(a.lyricShadow, true);
  assert.equal(stageSettings({ ...a, playerDisplay: 'lyrics' })['exclusive-modes'], 'lyric-only');
});

test('malformed reads are bounded, malformed writes rejected, and transient state excluded', () => {
  const input = {
    'album-size': 680, 'bg-dim': 0, 'lyric-offset': 25000, 'lyric-romaji-size-em': 0.748,
    'presentation-mode': true, 'lyric-font-size': NaN, 'background-type': 'unknown',
    'text-shadow': true, showTranslation: false, showKaraoke: 'true', surprise: 'ignore',
  };
  assert.deepEqual(normalizeStage(input), {
    'album-size': 600, 'bg-dim': 0, 'lyric-offset': 10000, 'lyric-romaji-size-em': 0.75,
    showTranslation: false,
  });
  for (const refined of [input, null, ['v'], { unknown: 1 }, { 'lyric-offset': 1 }, { 'presentation-mode': true }]) {
    assert.throws(() => appearanceSnapshot({ ...normalizeAppearance({}), refined }));
  }
  assert.deepEqual(normalizeStage({ 'lyric-offset': -99999 }), { 'lyric-offset': -10000 });
});

test('conditional settings preserve values across background, typography and layout changes', () => {
  const state = { ...stageDefaults, 'background-type': 'fluid', 'partial-bg': true, 'lyric-rotate': true,
    'custom-font': true, 'exclusive-modes': 'lyric-only' };
  for (const k of ['static-fluid', 'bg-dim-for-fluid-bg', 'bg-opacity', 'rotate-curvature', 'font-family', 'center-lyric']) {
    assert.equal(visibleField(k, state), true, k);
  }
  for (const k of ['bg-blur', 'gradient-bg-dynamic', 'lyric-fade', 'bg-blur-for-none-bg-mask']) {
    assert.equal(visibleField(k, state), false, k);
  }
  state['background-type'] = 'none';
  assert.equal(visibleField('bg-opacity', state), false);
  assert.equal(visibleField('partial-bg', state), false);
  assert.equal(visibleField('bg-dim-for-none-bg-mask', state), true);
});

test('custom fonts retain order without accepting CSS fragments or unbounded input', () => {
  const value = ' "Noto Sans", 微软雅黑，Noto Sans, sans-serif, url(about:blank),x; display:none';
  assert.deepEqual(fontNames(value), ['Noto Sans', '微软雅黑', 'sans-serif']);
  assert.equal(fontStack(value), '"Noto Sans", "微软雅黑", sans-serif');
  assert.equal(fontNames('z'.repeat(1024)).length, 0);
  assert.equal(fontNames(Array.from({ length: 24 }, (_, i) => 'f' + i).join(',')).length, 12);
});
