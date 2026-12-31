import { createApp, shallowReactive } from 'vue';
import type { UiAppearance } from '../../shared/contracts.js';
import { materialDefaults, type MaterialPreferences } from '../../shared/material.js';
import { getLanguage } from '../i18n.js';
import type { PaletteColor } from '../../shared/palette.js';
import type { ResolvedPalette } from './colors.js';
import { floatingBarColors } from './floating-bar.js';
import MaterialPanel from './MaterialPanel.vue';
import './material.css';

export interface SkinModel {
  options: MaterialPreferences;
  cover?: string;
  active: boolean;
  zh: boolean;
  mobile: boolean;
}

export class MaterialSkin {
  readonly trigger = document.getElementById('material-palette') as HTMLButtonElement;
  private readonly state = shallowReactive<SkinModel>({
    options: materialDefaults, active: false, zh: true,
    mobile: document.documentElement.dataset.platform === 'ios',
  });
  private readonly panel: { open(): void };
  private readonly player = document.querySelector<HTMLElement>('.player')!;
  private barSwatches?: readonly PaletteColor[];
  private barLight?: boolean;

  constructor(change: (patch: Partial<UiAppearance>) => void, prepare: () => void) {
    const host = document.createElement('div');
    document.body.append(host);
    const panel = createApp(MaterialPanel, {
      state: this.state,
      onSelect: (patch: Partial<MaterialPreferences>) =>
        change({ skin: 'material', material: { ...this.state.options, ...patch } }),
      onDefault: () => change({ skin: 'default' }),
      onVisible: (visible: boolean) => this.trigger.setAttribute('aria-expanded', String(visible)),
    });
    this.panel = panel.mount(host) as unknown as { open(): void };
    this.trigger.addEventListener('click', () => {
      prepare();
      this.panel.open();
    });
  }

  openFromSettings(): void {
    document.querySelector<HTMLDialogElement>('#appearance-settings-dialog[open]')?.close();
    this.trigger.focus();
    this.trigger.click();
  }

  private syncBar(swatches: readonly PaletteColor[], light: boolean): void {
    if (this.barSwatches === swatches && this.barLight === light) return;
    this.barSwatches = swatches;
    this.barLight = light;
    for (const [name, color] of Object.entries(floatingBarColors(swatches, light))) {
      this.player.style.setProperty('--bar-' + name, color);
    }
  }

  sync(appearance: UiAppearance, cover: string | undefined, swatches: readonly PaletteColor[], palette?: ResolvedPalette): void {
    const root = document.documentElement;
    const options = appearance.material ?? materialDefaults;
    Object.assign(this.state, { options, cover, active: !!palette, zh: getLanguage() === 'zh-CN' });
    root.dataset.skin = palette ? 'material' : 'default';
    const flags = ['hideLogo', 'capsule', 'classicLayout', 'floating', 'transparent', 'ignorePlayer', 'ignoreComments'] as const;
    for (const key of flags) root.classList.toggle('my-' + key, !!palette && options[key]);
    if (palette && options.floating && !this.state.mobile) this.syncBar(swatches, palette.light);
    for (const key of ['primary', 'secondary', 'background', 'surface'] as const) {
      if (palette) root.style.setProperty('--my-' + key, palette[key]);
      else root.style.removeProperty('--my-' + key);
    }
    if (palette) root.dataset.scheme = options.scheme;
    else delete root.dataset.scheme;
  }
}
