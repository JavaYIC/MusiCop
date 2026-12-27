import type { UiAppearance } from './contracts.js';

// Stable IDs follow the controls in the supplied RefinedNowPlaying 2.19.5 panel.
// They are data only. No plugin JavaScript, Electron bridge or remote code is loaded.
export const sections = [
  ['appearance', '外观', 'Style'], ['cover', '封面', 'Cover'], ['background', '背景', 'BG'],
  ['lyric', '歌词', 'Lyrics'], ['font', '字体', 'Font'], ['misc', '杂项', 'More'],
  ['experimental', '实验', 'Labs'], ['about', '关于', 'About'],
] as const;
export type Section = typeof sections[number][0];
type Option = readonly [value: string, zh: string, en: string];
interface Base { group: Section; key: string; label: string; en: string }
export type Field = Base & (
  | { type: 'toggle'; initial: boolean }
  | { type: 'select'; initial: string; options: readonly Option[] }
  | { type: 'range'; initial: number; min: number; max: number; step: number }
  | { type: 'font'; initial: string }
);

function toggle<K extends string>(group: Section, key: K, label: string, en: string, initial = false) {
  return { group, key, label, en, initial, type: 'toggle' } as const;
}
function slider<K extends string>(group: Section, key: K, label: string, en: string, initial: number,
  min: number, max: number, step = 1) {
  return { group, key, label, en, initial, type: 'range', min, max, step } as const;
}
function choice<K extends string, const O extends readonly Option[]>(group: Section, key: K,
  label: string, en: string, initial: O[number][0], options: O) {
  return { group, key, label, en, initial, type: 'select', options } as const;
}

export const fields = [
  choice('appearance', 'exclusive-modes', '显示', 'Layout', 'all', [
    ['all', '全部', 'Both'], ['lyric-only', '仅歌词', 'Lyrics'], ['song-info-only', '仅封面', 'Cover'],
  ]),
  toggle('appearance', 'center-lyric', '歌词居中', 'Center lyrics'),
  toggle('appearance', 'auto-hide-mini-song-info', '自动隐藏迷你歌曲信息', 'Auto-hide mini track info', true),
  choice('appearance', 'color-scheme', '颜色模式', 'Color mode', 'auto', [
    ['dark', '暗色', 'Dark'], ['light', '亮色', 'Light'], ['auto', '系统', 'System'],
  ]),
  choice('appearance', 'accent-color-variant', '沉浸主题色', 'Accent color', 'primary', [
    ['off', '关', 'Off'], ['primary', '鲜艳', 'Vivid'], ['secondary', '柔和', 'Soft'], ['tertiary', '偏色', 'Tint'],
  ]),
  toggle('appearance', 'text-shadow', '文字阴影', 'Text shadow'),
  toggle('appearance', 'text-glow', '文字辉光', 'Text glow'),
  toggle('appearance', 'refined-control-bar', '优化底栏', 'Refined controls', true),
  toggle('appearance', 'always-show-bottombar', '不自动隐藏底栏', 'Keep controls visible'),
  toggle('appearance', 'bottom-progressbar', '进度条贴底', 'Pin progress to bottom'),
  toggle('appearance', 'enable-progressbar-preview', '进度条悬停预览', 'Preview on hover', true),
  choice('cover', 'horizontal-align', '封面水平对齐', 'Horizontal alignment', 'left', [
    ['left', '居左', 'Left'], ['center', '居中', 'Center'],
  ]),
  choice('cover', 'vertical-align', '封面垂直对齐', 'Vertical alignment', 'bottom', [
    ['bottom', '居下', 'Bottom'], ['middle', '居中', 'Middle'],
  ]),
  toggle('cover', 'rectangle-cover', '方形专辑封面', 'Square cover', true),
  slider('cover', 'album-size', '专辑封面清晰度', 'Cover resolution', 200, 200, 800, 200),
  toggle('cover', 'cover-blurry-shadow', '封面弥散阴影', 'Diffuse cover shadow', true),
  choice('background', 'background-type', '类型', 'Background', 'blur', [
    ['fluid', '流体', 'Fluid'], ['blur', '模糊', 'Blur'], ['gradient', '渐变', 'Fade'],
    ['solid', '纯色', 'Solid'], ['none', '无', 'None'],
  ]),
  toggle('background', 'static-fluid', '静态流体', 'Static fluid'),
  toggle('background', 'gradient-bg-dynamic', '动态渐变', 'Animate gradient', true),
  slider('background', 'bg-blur', '模糊', 'Blur', 90, 0, 128),
  slider('background', 'bg-dim', '暗化', 'Dim', 55, 0, 100),
  slider('background', 'bg-dim-for-gradient-bg', '暗化', 'Dim', 45, 0, 100),
  slider('background', 'bg-dim-for-fluid-bg', '暗化', 'Dim', 30, 0, 90),
  slider('background', 'bg-blur-for-none-bg-mask', '遮罩模糊', 'Overlay blur', 0, 0, 100),
  slider('background', 'bg-dim-for-none-bg-mask', '遮罩暗化', 'Overlay dim', 0, 0, 90),
  slider('background', 'bg-opacity', '透明度', 'Transparency', 0, 0, 100),
  toggle('lyric', 'original-lyric-bold', '加粗首行', 'Bold original lyrics', true),
  slider('lyric', 'lyric-font-size', '字体大小', 'Font size', 32, 16, 64),
  slider('lyric', 'lyric-romaji-size-em', '罗马音', 'Romanization', 0.6, 0.3, 1.5, 0.05),
  slider('lyric', 'lyric-translation-size-em', '翻译', 'Translation', 1, 0.3, 1.5, 0.05),
  toggle('lyric', 'lyric-fade', '歌词渐隐', 'Fade lines'),
  toggle('lyric', 'lyric-zoom', '歌词缩放', 'Scale lines'),
  toggle('lyric', 'lyric-blur', '歌词模糊', 'Blur inactive lines'),
  toggle('lyric', 'lyric-rotate', '歌词旋转', 'Rotate lines'),
  slider('lyric', 'rotate-curvature', '曲率', 'Curvature', 25, 10, 80),
  choice('lyric', 'karaoke-animation', '逐字动画', 'Karaoke animation', 'float', [
    ['float', '上浮', 'Float'], ['slide', '滑动', 'Slide'],
  ]),
  choice('lyric', 'current-lyric-alignment-percentage', '当前歌词位置', 'Current line position', '50', [
    ['30', '居上', 'Upper'], ['50', '居中', 'Center'],
  ]),
  toggle('lyric', 'lyric-stagger', '错位滚动动画', 'Stagger transitions', true),
  choice('lyric', 'lyric-animation-timing', '动画曲线', 'Easing', 'smooth', [
    ['smooth', '平滑', 'Smooth'], ['sharp', '急促', 'Sharp'], ['lazy', '温和', 'Gentle'], ['easeout', '缓出', 'Ease out'],
  ]),
  toggle('lyric', 'lyric-glow', '长音发光动画', 'Glow on long notes', true),
  slider('lyric', 'lyric-offset', '全局偏移', 'Global offset', 0, -10000, 10000, 100),
  choice('lyric', 'lyric-contributors-display', '歌词贡献者显示', 'Lyric credits', 'hover', [
    ['show', '总是', 'Always'], ['hover', '鼠标移上', 'Hover'], ['hide', '隐藏', 'Hide'],
  ]),
  toggle('font', 'custom-font', '自定义字体', 'Custom fonts'),
  { group: 'font', key: 'font-family', label: '选择字体', en: 'Choose fonts', type: 'font', initial: '' },
  toggle('misc', 'hide-song-alias-name', '隐藏歌曲别名/译名', 'Hide alternate title'),
  toggle('misc', 'hide-comments', '隐藏评论区', 'Hide comments'),
  toggle('misc', 'partial-bg', '局部背景', 'Inset background'),
  slider('experimental', 'fluid-max-framerate', '流体帧率上限', 'Fluid frame rate', 4, 0, 4),
  slider('experimental', 'fluid-blur', '流体模糊度', 'Fluid blur', 6, 5, 7),
  toggle('experimental', 'hide-entire-bottombar-when-idle', '隐藏整个底栏', 'Hide entire bar on idle'),
  toggle('experimental', 'presentation-mode', '演示模式', 'Presentation mode'),
] as const satisfies readonly Field[];

type Control = typeof fields[number];
type ControlValue<T extends Control> = T extends { type: 'select' } ? T['options'][number][0] :
  T extends { type: 'font' } ? string : T['initial'];
export type StageSettings = { [T in Control as T['key']]: ControlValue<T> } & {
  showTranslation: boolean; showRomanization: boolean; showKaraoke: boolean; remaining: boolean;
};
export type StageKey = keyof StageSettings;
export type StageValue = StageSettings[StageKey];
type SharedKeys = 'exclusive-modes' | 'color-scheme' | 'accent-color-variant' | 'text-shadow' | 'presentation-mode';
export type StagePreferences = Partial<Omit<StageSettings, SharedKeys>>;
const shared = new Set<StageKey>(['exclusive-modes', 'color-scheme', 'accent-color-variant', 'text-shadow', 'presentation-mode']);
const extras = { showTranslation: true, showRomanization: true, showKaraoke: true, remaining: true };
export const stageDefaults: Readonly<StageSettings> = Object.freeze({
  ...Object.fromEntries(fields.map(field => [field.key, field.initial])), ...extras,
} as StageSettings);
export const fluidRates = [5, 10, 30, 60, Infinity] as const;

export function fontNames(input: string): string[] {
  const names = input.split(/[,，]/).map(s => s.trim().replace(/^(['"])(.+)\1$/, '$2').trim())
    .filter(s => s && s.length <= 80 && !/[\u0000-\u001f\u007f;{}()\\]/.test(s));
  return [...new Set(names)].slice(0, 12);
}
export function fontStack(input: string): string {
  return fontNames(input).map(s => /^(?:system-ui|sans-serif|serif|monospace|cursive|fantasy)$/i.test(s)
    ? s : JSON.stringify(s)).join(', ') || 'system-ui, sans-serif';
}

export function normalizeStage(value: unknown): StagePreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const result: Record<string, StageValue> = {};
  for (const field of fields) {
    const k = field.key;
    if (shared.has(k) || !Object.hasOwn(input, k)) continue;
    const raw = input[k];
    switch (field.type) {
      case 'toggle':
        if (typeof raw === 'boolean') result[k] = raw;
        break;
      case 'select':
        if (typeof raw === 'string' && field.options.some(option => option[0] === raw)) result[k] = raw;
        break;
      case 'font':
        if (typeof raw === 'string') result[k] = fontNames(raw.slice(0, 1024)).join(', ');
        break;
      case 'range':
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          const clamped = Math.min(field.max, Math.max(field.min, raw));
          result[k] = Number((field.min + Math.round((clamped - field.min) / field.step) * field.step).toFixed(3));
        }
    }
  }
  for (const k of Object.keys(extras)) {
    if (Object.hasOwn(input, k) && typeof input[k] === 'boolean') result[k] = input[k];
  }
  return result;
}

// Keep existing preferences authoritative. The library and mini player can change them too.
const layouts = { both: 'all', lyrics: 'lyric-only', cover: 'song-info-only' } as const;
const colors = { off: 'off', soft: 'secondary', vivid: 'primary', tinted: 'tertiary' } as const;
export function stageSettings(a: Readonly<UiAppearance>): StageSettings {
  return {
    ...stageDefaults,
    // The split view centers the cover and caption as a unit. Keep explicit alignment preferences.
    ...(a.playerDisplay === 'both' ? { 'horizontal-align': 'center', 'vertical-align': 'middle' } as const : {}),
    ...a.refined,
    'exclusive-modes': layouts[a.playerDisplay],
    'color-scheme': a.playerTheme === 'app' || a.playerTheme === 'system' ? 'auto' : a.playerTheme,
    'accent-color-variant': colors[a.coverTone],
    'text-shadow': a.lyricShadow,
    'text-glow': !a.lyricShadow && !!a.refined?.['text-glow'],
    'presentation-mode': false,
  };
}

export function stagePatch(a: Readonly<UiAppearance>, key: StageKey, value: StageValue): Partial<UiAppearance> {
  if (key === 'exclusive-modes') return { playerDisplay: value === 'lyric-only' ? 'lyrics' : value === 'song-info-only' ? 'cover' : 'both' };
  if (key === 'color-scheme') return { playerTheme: value === 'light' || value === 'dark' ? value : 'system' };
  if (key === 'accent-color-variant') return {
    coverTone: value === 'primary' ? 'vivid' : value === 'secondary' ? 'soft' : value === 'tertiary' ? 'tinted' : 'off',
  };
  if (key === 'presentation-mode') return {};
  if (key === 'text-shadow') return {
    lyricShadow: value === true, ...(value ? { refined: { ...a.refined, 'text-glow': false } } : {}),
  };
  return {
    refined: normalizeStage({ ...a.refined, [key]: value }),
    ...(key === 'text-glow' && value ? { lyricShadow: false } : {}),
  };
}

export function visibleField(key: string, s: Readonly<StageSettings>): boolean {
  const bg = s['background-type'];
  switch (key) {
    case 'center-lyric': case 'auto-hide-mini-song-info': return s['exclusive-modes'] === 'lyric-only';
    case 'bottom-progressbar': return s['refined-control-bar'];
    case 'static-fluid': case 'bg-dim-for-fluid-bg': return bg === 'fluid';
    case 'gradient-bg-dynamic': case 'bg-dim-for-gradient-bg': return bg === 'gradient';
    case 'bg-blur': case 'bg-dim': return bg === 'blur';
    case 'bg-blur-for-none-bg-mask': case 'bg-dim-for-none-bg-mask': return bg === 'none';
    case 'partial-bg': return bg !== 'none';
    case 'bg-opacity': return bg !== 'none' && s['partial-bg'];
    case 'rotate-curvature': return s['lyric-rotate'];
    case 'lyric-fade': return !s['lyric-rotate'];
    case 'font-family': return s['custom-font'];
    default: return true;
  }
}
