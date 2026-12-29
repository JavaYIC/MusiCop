import type { UiAppearance } from '../shared/contracts.js';
import { materialDefaults } from '../shared/material.js';
import { MaterialSkin } from './material/skin.js';
import { dynamicPalettes, paletteFor, sampleMaterialCover } from './material/colors.js';
import { FloatingLyricBar } from './lyric-bar/controller.js';
import { getLanguage, localize, localizeAttribute, setLanguage, type MessageKey } from './i18n.js';

type SettingsSection = readonly [name: MessageKey, contents: HTMLElement];
type Rgb = readonly [number, number, number];

const choices = {
  language: [['zh-CN', 'appearance.chinese'], ['en', 'appearance.english']],
  theme: [['system', 'appearance.system'], ['light', 'appearance.day'], ['dark', 'appearance.night']],
  miniStyle: [['classic', 'appearance.classic'], ['adaptive', 'appearance.adaptive']],
  miniVariant: [['strip', 'appearance.strip'], ['cover', 'appearance.coverCard'], ['wide', 'appearance.wide']],
} as const;

const presets = [
  ['swatch.moss', '#a9cb78'], ['swatch.amber', '#d78536'], ['swatch.crimson', '#bb5369'], ['swatch.blossom', '#d884a1'],
  ['swatch.persimmon', '#dc5932'], ['swatch.citrus', '#c1ab58'], ['swatch.bamboo', '#6caa8a'], ['swatch.teal', '#5fb1b5'],
  ['swatch.indigo', '#676fc1'], ['swatch.sky', '#7197d6'], ['swatch.lilac', '#a483cb'], ['swatch.smoke', '#8c9299'],
  ['swatch.maple', '#b94735'], ['swatch.brick', '#ab574c'], ['swatch.berry', '#a94d74'], ['swatch.pomegranate', '#b43a59'],
  ['swatch.coral', '#e47c69'], ['swatch.apricot', '#d3a168'], ['swatch.honey', '#bd913d'], ['swatch.mustard', '#a28b40'],
  ['swatch.olive', '#828f45'], ['swatch.grass', '#71965c'], ['swatch.pine', '#45816f'], ['swatch.forest', '#2d7667'],
  ['swatch.sage', '#86a789'], ['swatch.lagoon', '#318f8a'], ['swatch.ice', '#6babb9'], ['swatch.sea', '#498fbe'],
  ['swatch.deepSea', '#396a9c'], ['swatch.mist', '#63849b'], ['swatch.cobalt', '#4c69b9'], ['swatch.iris', '#726cb0'],
  ['swatch.wisteria', '#8d74af'], ['swatch.grape', '#875493'], ['swatch.plum', '#935e81'], ['swatch.milkTea', '#a58062'],
  ['swatch.limestone', '#939284'], ['swatch.rain', '#667984'], ['swatch.charcoal', '#59646c'],
] as const;

const hexColor = /^#[a-f0-9]{6}$/i;
const fallbackAccent = '#dc5932';
const sidebarLabels: Readonly<Record<string, MessageKey>> = {
  charts: 'charts.title',
  square: 'square.title',
  artists: 'artists.title',
  podcasts: 'podcasts.title',
  files: 'localMusic.title',
  recent: 'ui.recent', plugins: 'ui.plugins', collection: 'ui.favorites', playlists: 'ui.browsePlaylists',
  saved: 'ui.savedPlaylists', local: 'app.localLists',
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, key?: MessageKey): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (key) localize(node, key);
  return node;
}

function rgb(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function hex([red, green, blue]: Rgb): string {
  return '#' + [red, green, blue].map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('');
}

function blend(from: Rgb, to: Rgb, amount: number): Rgb {
  return [
    from[0] + (to[0] - from[0]) * amount,
    from[1] + (to[1] - from[1]) * amount,
    from[2] + (to[2] - from[2]) * amount,
  ];
}

function luminance(value: Rgb): number {
  const [red, green, blue] = value.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : Math.pow((normalized + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first: Rgb, second: Rgb): number {
  const firstLuminance = luminance(first);
  const secondLuminance = luminance(second);
  return (Math.max(firstLuminance, secondLuminance) + 0.05) / (Math.min(firstLuminance, secondLuminance) + 0.05);
}

const black: Rgb = [0, 0, 0];
const white: Rgb = [255, 255, 255];

function readableAccent(accent: Rgb, against: Rgb): Rgb {
  const direction = contrast(white, against) > contrast(black, against) ? white : black;
  for (let amount = 0; amount < 1; amount += 0.04) {
    const candidate = blend(accent, direction, amount);
    if (contrast(candidate, against) >= 4.65) return candidate;
  }
  return direction;
}

function colorFromArtwork(image: HTMLImageElement): string | undefined {
  const canvas = element('canvas');
  const sampleSize = 24;
  canvas.width = sampleSize;
  canvas.height = sampleSize;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return undefined;
  context.drawImage(image, 0, 0, sampleSize, sampleSize);
  const { data } = context.getImageData(0, 0, sampleSize, sampleSize);
  const bins = new Map<number, { weight: number; red: number; green: number; blue: number }>();
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index];
    const green = data[index + 1];
    const blue = data[index + 2];
    const high = Math.max(red, green, blue);
    const low = Math.min(red, green, blue);
    if (data[index + 3] < 220 || high - low < 24 || high < 42 || low > 220) continue;

    const key = (red >> 5) * 64 + (green >> 5) * 8 + (blue >> 5);
    const bin = bins.get(key) ?? { weight: 0, red: 0, green: 0, blue: 0 };
    const weight = 0.6 + (high - low) / 255;
    bin.weight += weight;
    bin.red += red * weight;
    bin.green += green * weight;
    bin.blue += blue * weight;
    bins.set(key, bin);
  }
  const strongest = [...bins.values()].sort((first, second) => second.weight - first.weight)[0];
  return strongest && hex([
    strongest.red / strongest.weight,
    strongest.green / strongest.weight,
    strongest.blue / strongest.weight,
  ]);
}

function safeArtwork(value?: string): string | undefined {
  if (!value) return undefined;
  if (/^\.\/demo-(morning|shore|lantern)\.webp$/.test(value)) return new URL(value, location.href).href;
  let url: URL;
  try { url = new URL(value, location.href); } catch { return undefined; }
  if (url.username || url.password) return undefined;
  if (url.protocol === 'https:' || (url.protocol === 'app:' && url.host === 'player')) return url.href;
  return undefined;
}

function field(title: MessageKey): HTMLFieldSetElement {
  const group = element('fieldset', 'appearance-field');
  group.append(element('legend', 'appearance-label', title));
  return group;
}

function action(text: MessageKey | undefined, className: string, run: () => void): HTMLButtonElement {
  const button = element('button', className, text);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

export class AppearanceController {
  private readonly root = document.documentElement;
  private readonly mobile = this.root.dataset.platform === 'ios';
  private readonly darkSystem = matchMedia('(prefers-color-scheme: dark)');
  private readonly refreshControls: Array<() => void> = [];
  private readonly sampledColors = new Map<string, { classic?: string; material?: string }>();
  private readonly skins: MaterialSkin;
  readonly lyricBar: FloatingLyricBar;
  private materialColor?: string;
  private requestedMaterial = false;
  private appearance: UiAppearance;
  private artwork?: string;
  private sampledArtwork?: string;
  private coverColor?: string;
  private groupNumber = 0;
  private closePalette?: () => void;

  constructor(initial: UiAppearance, private readonly onChange: (value: UiAppearance) => void) {
    this.appearance = { ...initial, hiddenNav: [...initial.hiddenNav] };
    if (initial.language) setLanguage(initial.language);
    this.bindPalette();
    this.skins = new MaterialSkin(patch => this.update(patch), () => {
      this.closePalette?.();
      this.sampleArtwork(true);
    });
    this.lyricBar = new FloatingLyricBar(lyricBar => this.update({ lyricBar }));
    const sections: SettingsSection[] = [
      ['appearance.tab', this.generalAppearance()],
      ['appearance.sidebar', this.sidebarSettings()],
      ['skin.tab', this.skinSettings()],
      ['bar.tab', this.lyricBar.section],
    ];
    if (!this.mobile) sections.push(['ui.miniPlayer', this.miniSettings()], ['lyrics.desktop', this.desktopLyricsSettings()]);
    this.bindSettings('app-settings', 'appearance-settings-dialog', 'ui.settings', sections);
    this.darkSystem.addEventListener('change', () => this.apply());
    this.apply();
  }

  get current(): Readonly<UiAppearance> { return this.appearance; }

  get value(): UiAppearance { return { ...this.appearance, hiddenNav: [...this.appearance.hiddenNav] }; }

  get theme(): 'light' | 'dark' {
    const palette = this.palette;
    if (palette) return palette.light ? 'light' : 'dark';
    return this.defaultTheme;
  }

  private get palette() {
    return this.appearance.skin === 'material'
      ? paletteFor(this.appearance.material ?? materialDefaults, this.materialColor, this.darkSystem.matches)
      : undefined;
  }

  private get needsCoverSeed(): boolean {
    const options = this.appearance.material ?? materialDefaults;
    return this.appearance.lyricBar?.backgroundMode === 'cover' ||
      this.skins.trigger.getAttribute('aria-expanded') === 'true' ||
      (this.appearance.skin === 'material' && options.source === 'cover' && options.scheme.startsWith('dynamic-'));
  }

  private get defaultTheme(): 'light' | 'dark' {
    const preference = this.appearance.theme;
    return preference === 'system' ? (this.darkSystem.matches ? 'dark' : 'light') : preference;
  }

  update(patch: Partial<UiAppearance>): void {
    const previous = this.appearance;
    const next = { ...previous, ...patch };
    if (patch.lyricBar) next.inlineLyrics = patch.lyricBar.enabled;
    else if (patch.inlineLyrics !== undefined && next.lyricBar) {
      next.lyricBar = { ...next.lyricBar, enabled: patch.inlineLyrics };
    }
    if (patch.hiddenNav) next.hiddenNav = [...patch.hiddenNav];
    const keys = Object.keys(patch) as Array<keyof UiAppearance>;
    const unchanged = keys.every((key) => key === 'hiddenNav'
      ? next.hiddenNav.join(',') === previous.hiddenNav.join(',')
      : next[key] === previous[key]);
    if (unchanged) return;
    this.appearance = next;
    if (patch.language) setLanguage(patch.language);
    this.apply();
    this.sampleArtwork();
    this.onChange(this.value);
  }

  setArtwork(value?: string): void {
    const url = safeArtwork(value);
    if (url === this.artwork) return;
    this.artwork = url;
    this.sampledArtwork = undefined;
    this.coverColor = undefined;
    // Keep the last palette while the next cover loads to avoid a flash of fallback purple.
    if (!url || !this.needsCoverSeed) this.materialColor = undefined;
    this.root.style.setProperty('--art-image', url ? `url(${JSON.stringify(url)})` : 'none');
    this.applyColors();
    this.sampleArtwork();
  }

  private apply(): void {
    const { coverTone, hiddenNav, inlineLyrics, lyricShadow, miniStyle, miniVariant, playerDisplay, playerTheme } = this.appearance;
    this.root.dataset.theme = this.theme;
    this.root.classList.toggle('dark', this.theme === 'dark');
    const playerBase = this.appearance.material?.ignorePlayer ? this.defaultTheme : this.theme;
    this.root.dataset.playerTheme = playerTheme === 'app' ? playerBase :
      playerTheme === 'system' ? (this.darkSystem.matches ? 'dark' : 'light') : playerTheme;
    this.root.dataset.playerDisplay = playerDisplay;
    this.root.dataset.coverTone = coverTone;
    this.root.dataset.lyricShadow = String(lyricShadow);
    this.root.dataset.inlineLyrics = String(inlineLyrics);
    this.root.dataset.miniStyle = miniStyle;
    this.root.dataset.miniVariant = miniVariant;
    for (const item of document.querySelectorAll<HTMLElement>('[data-nav-key]')) {
      item.toggleAttribute('data-appearance-hidden', hiddenNav.includes(item.dataset.navKey ?? ''));
    }
    this.applyColors();
    for (const refresh of this.refreshControls) refresh();
  }

  private applyColors(): void {
    const { accent, coverTone } = this.appearance;
    const palette = this.palette;
    this.skins.sync(this.appearance, this.materialColor, palette);
    const originalSeed = rgb(hexColor.test(accent) ? accent : fallbackAccent);
    const accentSeed = palette ? rgb(palette.primary) : originalSeed;
    const dark = this.theme === 'dark';
    const appBackground = rgb(palette?.background ?? (dark ? '#2a2a28' : '#f1f0ef'));
    const focus = readableAccent(accentSeed, appBackground);
    const fillText = contrast(focus, white) > contrast(focus, black) ? '#ffffff' : '#151914';
    this.root.style.setProperty('--appearance-accent', hex(accentSeed));
    this.root.style.setProperty('--accent', hex(focus));
    this.root.style.setProperty('--accent-text', fillText);
    if (palette) {
      this.root.style.setProperty('--my-ink', hex(readableAccent(rgb(palette.secondary), appBackground)));
      this.root.style.setProperty('--my-contrast', contrast(appBackground, white) > contrast(appBackground, black) ? '#fff' : '#000');
      this.root.style.setProperty('--my-on-primary', contrast(accentSeed, white) > contrast(accentSeed, black) ? '#fff' : '#111');
    } else {
      this.root.style.removeProperty('--my-ink');
      this.root.style.removeProperty('--my-contrast');
      this.root.style.removeProperty('--my-on-primary');
    }

    const playerDark = this.root.dataset.playerTheme === 'dark';
    const useSkin = palette && !this.appearance.material?.ignorePlayer && this.appearance.playerTheme === 'app';
    const originalDark = this.appearance.playerTheme === 'app' ? this.defaultTheme === 'dark' : playerDark;
    const base = rgb(originalDark ? '#191918' : '#f8f8f6');
    const coverSeed = this.coverColor ? rgb(this.coverColor) : originalSeed;
    const scheme = this.appearance.material?.scheme ?? '';
    const family = scheme.startsWith('dynamic-') ? scheme.replace(/-(dark|light|auto)$/, '') : 'dynamic-default';
    const cover = this.appearance.lyricBar?.backgroundMode === 'cover' && this.materialColor
      ? dynamicPalettes(this.materialColor)[family + (dark ? '-dark' : '-light')] : undefined;
    this.lyricBar.sync(this.appearance, dark, hex(coverSeed), cover);
    const tones = { off: 0, soft: 0.08, vivid: 0.22, tinted: 0.14 };
    const tint = coverTone === 'tinted' ? blend(coverSeed, originalSeed, 0.6) : coverSeed;
    const originalBackground = blend(base, tint, tones[coverTone]);
    const originalAccent = readableAccent(coverTone === 'off' ? originalSeed : tint, originalBackground);
    const playerBackground = useSkin ? appBackground : originalBackground;
    const playerAccent = useSkin ? focus : originalAccent;
    this.root.toggleAttribute('data-material-player', !!useSkin);
    if (palette && this.appearance.material?.ignoreComments) {
      this.root.style.setProperty('--my-comment-canvas', hex(originalBackground));
      this.root.style.setProperty('--my-comment-accent', hex(originalAccent));
      this.root.style.setProperty('--my-comment-text', originalDark ? '#f2f3ed' : '#232822');
      this.root.style.setProperty('--my-comment-muted', originalDark ? '#c4cbc0' : '#4b564c');
    } else {
      for (const key of ['canvas', 'accent', 'text', 'muted']) this.root.style.removeProperty('--my-comment-' + key);
    }
    this.root.style.setProperty('--cover-accent', hex(coverSeed));
    this.root.style.setProperty('--player-canvas', hex(playerBackground));
    this.root.style.setProperty('--player-accent', hex(playerAccent));
    this.root.style.setProperty('--player-accent-text', contrast(playerAccent, white) > contrast(playerAccent, black) ? '#ffffff' : '#151914');
  }

  private sampleArtwork(preview = false): void {
    const url = this.artwork;
    const material = preview || this.needsCoverSeed;
    if (!url || (!material && this.appearance.coverTone === 'off')) return;
    if (url === this.sampledArtwork && (!material || this.requestedMaterial)) return;
    this.sampledArtwork = url;
    this.requestedMaterial = material;
    const cached = this.sampledColors.get(url);
    if (cached && (!material || 'material' in cached)) {
      this.coverColor = cached.classic;
      this.materialColor = cached.material;
      this.applyColors();
      return;
    }

    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.onload = () => {
      let color: string | undefined;
      try { color = colorFromArtwork(image); } catch { /* This image cannot be sampled. */ }
      this.storeArtworkColor(url, color, material ? sampleMaterialCover(image) : undefined, material);
    };
    image.onerror = () => this.storeArtworkColor(url, undefined, undefined, material);
    image.src = url;
  }

  private storeArtworkColor(url: string, color: string | undefined, seed: string | undefined, material: boolean): void {
    if (!material && this.sampledColors.get(url)?.material) return;
    if (this.sampledColors.size >= 24) {
      const oldest = this.sampledColors.keys().next();
      if (!oldest.done) this.sampledColors.delete(oldest.value);
    }
    this.sampledColors.set(url, { classic: color, ...(material ? { material: seed } : {}) });
    if (url === this.artwork) {
      this.coverColor = color;
      this.materialColor = seed;
      this.applyColors();
    }
  }

  private bindPalette(): void {
    const trigger = document.getElementById('app-theme');
    if (!trigger) return;
    const anchor = element('div', 'appearance-anchor');
    const menu = element('div', 'appearance-menu');
    menu.id = 'appearance-menu';
    const contents = element('div', 'appearance-menu-body');
    contents.append(
      this.selection('theme', 'appearance.colorMode', choices.theme),
      this.accentPicker(),
    );
    menu.append(contents);
    trigger.before(anchor);
    anchor.append(trigger, menu);
    trigger.setAttribute('aria-controls', menu.id);
    const openMenu = (open: boolean) => {
      trigger.setAttribute('aria-expanded', String(open));
      menu.dataset.open = String(open);
      menu.inert = !open;
    };
    openMenu(false);
    anchor.addEventListener('focusout', event => {
      if (event.relatedTarget instanceof Node && !anchor.contains(event.relatedTarget)) openMenu(false);
    });
    this.closePalette = () => openMenu(false);
    trigger.addEventListener('click', () => openMenu(menu.dataset.open !== 'true'));
    document.addEventListener('pointerdown', (event) => {
      if (event.target instanceof Node && !anchor.contains(event.target)) openMenu(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || menu.dataset.open !== 'true') return;
      openMenu(false);
      trigger.focus();
      event.preventDefault();
    });
  }

  private bindSettings(triggerId: string, id: string, title: MessageKey, sections: SettingsSection[]): void {
    const trigger = document.getElementById(triggerId);
    if (!trigger) return;
    const dialog = element('dialog', 'appearance-dialog');
    dialog.id = id;
    const heading = element('h2', undefined, title);
    heading.id = id + '-title';
    dialog.setAttribute('aria-labelledby', heading.id);
    const close = action(undefined, 'appearance-close', () => dialog.close());
    localizeAttribute(close, 'aria-label', 'ui.close');
    const top = element('header', 'appearance-dialog-header');
    top.append(heading, close);

    const navigation = element('nav', 'appearance-dialog-nav');
    localizeAttribute(navigation, 'aria-label', 'appearance.categories');
    const body = element('div', 'appearance-dialog-body');
    const right = element('div', 'appearance-dialog-content');
    function select(selected: number): void {
      sections.forEach(([, section], index) => {
        section.hidden = index !== selected;
        navigation.children[index].setAttribute('aria-pressed', String(index === selected));
      });
      right.scrollTop = 0;
    }
    sections.forEach(([name, section], index) => {
      const button = action(name, 'appearance-tab', () => select(index));
      navigation.append(button);
      section.prepend(element('h3', 'appearance-section-heading', name));
      right.append(section);
    });
    body.append(navigation, right);
    dialog.append(top, body);
    document.body.append(dialog);
    select(0);
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', id);
    trigger.addEventListener('click', () => {
      this.closePalette?.();
      if (!dialog.open) dialog.showModal();
    });
  }

  private selection<Key extends keyof UiAppearance>(key: Key, title: MessageKey, options: readonly (readonly [UiAppearance[Key], MessageKey])[]): HTMLFieldSetElement {
    const group = field(title);
    const segments = element('div', 'appearance-segments');
    const name = `appearance-choice-${++this.groupNumber}`;
    for (const [value, description] of options) {
      const label = element('label', 'appearance-segment');
      const input = element('input');
      input.type = 'radio';
      input.name = name;
      input.value = String(value);
      input.addEventListener('change', () => this.update({ [key]: value } as Pick<UiAppearance, Key>));
      label.append(input, element('span', undefined, description));
      segments.append(label);
      this.refreshControls.push(() => {
        input.checked = this.appearance[key] === value;
      });
    }
    group.append(segments);
    return group;
  }

  private accentPicker(): HTMLFieldSetElement {
    const group = field('appearance.accent');
    const swatches = element('div', 'appearance-swatches');
    for (const [name, color] of presets) {
      const button = action(undefined, 'appearance-swatch', () => this.update({ accent: color }));
      button.style.setProperty('--swatch-color', color);
      localizeAttribute(button, 'title', name);
      localizeAttribute(button, 'aria-label', name);
      swatches.append(button);
      this.refreshControls.push(() => button.setAttribute('aria-pressed', String(this.appearance.accent.toLowerCase() === color)));
    }

    const custom = element('div', 'appearance-color-label');
    const preview = element('input', 'appearance-color-picker');
    preview.type = 'color';
    localizeAttribute(preview, 'aria-label', 'appearance.customColor');
    preview.addEventListener('change', () => this.update({ accent: preview.value }));
    const input = element('input', 'appearance-hex-input');
    input.type = 'text';
    input.pattern = '#[0-9a-fA-F]{6}';
    input.maxLength = 7;
    input.spellcheck = false;
    localizeAttribute(input, 'aria-label', 'appearance.hex');
    const applyHex = () => {
      const value = input.value.trim().toLowerCase();
      if (hexColor.test(value)) this.update({ accent: value });
      else input.value = this.appearance.accent;
    };
    input.addEventListener('change', applyHex);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') applyHex();
    });
    custom.append(element('span', undefined, 'appearance.custom'), preview, input);
    group.append(swatches, custom);
    this.refreshControls.push(() => {
      preview.value = this.appearance.accent;
      input.value = this.appearance.accent;
    });
    return group;
  }

  private switchControl(title: MessageKey, enabled: () => boolean, changed: (checked: boolean) => void): HTMLElement {
    const row = element('label', 'appearance-switch-row');
    const input = element('input', 'appearance-switch');
    input.type = 'checkbox';
    input.addEventListener('change', () => changed(input.checked));
    row.append(element('span', undefined, title), input);
    this.refreshControls.push(() => { input.checked = enabled(); });
    return row;
  }

  private generalAppearance(): HTMLElement {
    const section = element('section', 'appearance-section');
    const languages = field('appearance.language');
    const segments = element('div', 'appearance-segments');
    for (const [language, name] of choices.language) {
      const button = action(name, 'appearance-segment appearance-segment-button', () => this.update({ language }));
      button.lang = language;
      segments.append(button);
      this.refreshControls.push(() => button.setAttribute('aria-pressed', String(getLanguage() === language)));
    }
    languages.append(segments);
    const theme = this.selection('theme', 'appearance.colorMode', choices.theme);
    const accent = this.accentPicker();
    const hint = element('p', 'appearance-hint', 'skin.hint');
    const configure = action('skin.configure', 'appearance-action', () => this.skins.openFromSettings());
    this.refreshControls.push(() => {
      const enabled = this.appearance.skin === 'material';
      theme.hidden = accent.hidden = enabled;
      hint.hidden = configure.hidden = !enabled;
    });
    section.append(languages, theme, accent, hint, configure);
    return section;
  }

  private skinSettings(): HTMLElement {
    const section = element('section', 'appearance-section');
    const list = element('div', 'skin-list');
    for (const id of ['default', 'material'] as const) {
      const button = action(undefined, 'skin-choice', () => this.update({ skin: id }));
      button.id = 'skin-' + id;
      const preview = element('span', 'skin-sample');
      preview.setAttribute('aria-hidden', 'true');
      preview.append(element('i'), element('i'), element('i'));
      const title = element('span', 'skin-name', id === 'default' ? 'skin.default' : undefined);
      if (id === 'material') title.textContent = 'Material You';
      button.append(preview, title);
      list.append(button);
      this.refreshControls.push(() => {
        button.setAttribute('aria-pressed', String(id === (this.appearance.skin ?? 'default')));
        if (id === 'default') button.style.setProperty('--skin-sample', this.appearance.accent);
      });
    }
    const configure = action('skin.configure', 'appearance-action', () => this.skins.openFromSettings());
    configure.id = 'skin-configure';
    section.append(list, configure);
    return section;
  }

  private sidebarSettings(): HTMLElement {
    const section = element('section', 'appearance-section');
    for (const item of document.querySelectorAll<HTMLElement>('[data-nav-key]')) {
      const key = item.dataset.navKey;
      if (!key || !Object.hasOwn(sidebarLabels, key) || (this.mobile && (key === 'plugins' || key === 'files'))) continue;
      section.append(this.switchControl(sidebarLabels[key], () => !this.appearance.hiddenNav.includes(key), (checked) => {
        const hidden = this.appearance.hiddenNav.filter((entry) => entry !== key);
        this.update({ hiddenNav: checked ? hidden : [...hidden, key] });
      }));
    }
    if (!section.childElementCount) section.append(element('p', 'appearance-hint', 'appearance.noSidebarItems'));
    return section;
  }

  private miniSettings(): HTMLElement {
    const section = element('section', 'appearance-section');
    const style = this.selection('miniStyle', 'appearance.style', choices.miniStyle);
    const variant = this.selection('miniVariant', 'appearance.adaptiveLayout', choices.miniVariant);
    this.refreshControls.push(() => { variant.disabled = this.appearance.miniStyle !== 'adaptive'; });
    section.append(style, variant);
    return section;
  }

  private desktopLyricsSettings(): HTMLElement {
    const section = element('section', 'appearance-section');
    const desktopTrigger = document.querySelector<HTMLElement>('#toggle-desktop-lyrics, #desktop-lyrics-toggle, #desktop-lyrics');
    if (desktopTrigger) {
      section.append(action('appearance.toggleDesktop', 'appearance-action', () => desktopTrigger.click()));
    }
    const delay = field('appearance.desktopDelay');
    const input = element('input', 'appearance-number');
    input.type = 'number';
    input.min = '-5000';
    input.max = '5000';
    input.step = '100';
    localizeAttribute(input, 'aria-label', 'appearance.delayLabel');
    const row = element('div', 'appearance-delay');
    row.append(input, element('span', undefined, 'appearance.milliseconds'), action('appearance.reset', 'appearance-action', () => this.update({ desktopOffsetMs: 0 })));
    delay.append(row, element('p', 'appearance-hint', 'appearance.delayHelp'));
    input.addEventListener('change', () => {
      const offset = input.valueAsNumber;
      if (Number.isFinite(offset)) this.update({ desktopOffsetMs: Math.max(-5000, Math.min(5000, Math.round(offset / 100) * 100)) });
      else input.value = String(this.appearance.desktopOffsetMs);
    });
    this.refreshControls.push(() => { input.value = String(this.appearance.desktopOffsetMs); });
    section.append(delay);
    return section;
  }
}
