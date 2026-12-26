import { createApp, h, shallowRef } from 'vue';
import type { RendererMusicApi, UiAppearance } from '../../shared/contracts.js';
import type { StageLink } from '../../shared/now-playing.js';
import { fontStack, stageDefaults, stagePatch, stageSettings, type StageKey, type StageValue } from '../../shared/refined.js';
import type { AppearanceController } from '../appearance.js';
import type { Player } from '../player.js';
import { getLanguage, onLanguageChange } from '../i18n.js';
import StagePanel from './StagePanel.vue';

export class NowPage {
  private readonly root = document.documentElement;
  private readonly panel = shallowRef<InstanceType<typeof StagePanel>>();
  private readonly options = shallowRef(stageDefaults);
  private readonly language = shallowRef(getLanguage());
  private presenting = false;

  constructor(
    private readonly appearances: AppearanceController,
    private readonly player: Player,
    private readonly api: RendererMusicApi,
    private readonly notify: (message: string) => void,
  ) {
    const host = document.createElement('div');
    host.id = 'refined-player';
    document.body.append(host);
    createApp({ render: () => h(StagePanel, {
      ref: this.panel, settings: this.options.value, appearance: this.appearances.current,
      zh: this.language.value === 'zh-CN', mobile: this.root.dataset.platform === 'ios',
      onChange: (key: StageKey, value: StageValue) => this.change(key, value),
      onUpdate: (patch: Partial<UiAppearance>) => this.appearances.update(patch),
      onOpen: (kind: StageLink) => this.openLink(kind),
      onVisibility: (open: boolean) => this.root.toggleAttribute('data-settings-open', open),
    }) }).mount(host);
    onLanguageChange(next => { this.language.value = next; });
    this.player.lyricsPanel.onLayer = (key, value) => this.change(key, value);
    this.apply();
  }

  private openLink(kind: StageLink, cover?: string): void {
    void this.api.openStageLink(kind, cover).catch(() =>
      this.notify(this.language.value === 'zh-CN' ? '无法打开链接' : 'Could not open link'));
  }

  private change(key: StageKey, value: StageValue): void {
    if (key === 'presentation-mode') {
      this.presenting = value === true;
      this.apply();
      return;
    }
    this.appearances.update(stagePatch(this.appearances.current, key, value));
  }

  apply(): void {
    const s = stageSettings(this.appearances.current);
    s['presentation-mode'] = this.presenting;
    this.options.value = s;
    this.root.dataset.stagePartial = String(s['partial-bg'] && s['background-type'] !== 'none');
    this.root.dataset.presenting = String(this.presenting);
    if (s['custom-font'] && s['font-family']) this.root.style.setProperty('--rnp-font', fontStack(s['font-family']));
    else this.root.style.removeProperty('--rnp-font');
    this.player.lyricsPanel.configureStage(s);
  }

  setPage(open: boolean): void {
    if (!open) {
      this.panel.value?.close(false);
      this.player.lyricsPanel.setCopyMode(false);
      if (this.presenting) this.change('presentation-mode', false);
    }
  }
}
