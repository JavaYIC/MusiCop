import { stageLink } from '../../shared/now-playing.js';
import { getLanguage } from '../i18n.js';
import type { Player } from '../player.js';
import './actions.css';

interface Action {
  icon: string;
  label: string;
  run: () => void;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The desktop session denies permission requests. Copy only the explicit
    // selection on the current gesture; no clipboard read or permission grant.
    const input = document.createElement('textarea');
    const previous = document.activeElement;
    input.className = 'stage-copy-buffer';
    input.readOnly = true;
    input.value = text;
    document.body.append(input);
    input.select();
    try { return document.execCommand('copy'); }
    catch { return false; }
    finally {
      input.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
  }
}

export class StageMenu {
  private readonly menu = document.createElement('div');
  private anchor?: HTMLElement;

  constructor(
    private readonly player: Player, private readonly notify: (value: string) => void,
    private readonly openCover: (url: string) => void,
  ) {
    this.menu.id = 'stage-menu';
    this.menu.setAttribute('role', 'menu');
    this.menu.hidden = true;
    document.body.append(this.menu);
    const stage = document.querySelector<HTMLElement>('.now-playing')!;
    stage.addEventListener('contextmenu', e => this.trigger(e));
    document.addEventListener('pointerdown', event => {
      if (!this.menu.hidden && !event.composedPath().includes(this.menu)) this.close();
    }, true);
    document.addEventListener('keydown', event => {
      if (this.menu.hidden) return;
      const nodes = Array.from(this.menu.querySelectorAll('button'));
      const at = nodes.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        this.close(true);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = (at + (event.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length;
        nodes[next]?.focus();
      }
    }, true);
    window.addEventListener('resize', () => this.close());
    window.addEventListener('blur', () => this.close());
  }

  close(restoreFocus = false): void {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.menu.replaceChildren();
    if (restoreFocus) this.anchor?.focus({ preventScroll: true });
    this.anchor = undefined;
  }

  private trigger(event: MouseEvent): void {
    const root = document.documentElement;
    if (root.dataset.presentation !== 'now' || root.dataset.windowMode !== 'normal' || !this.player.current) return;
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>(
      '#now-title,#now-alias,#now-artist,#now-album,#now-artwork,.lyric-line,#stage-mini-title,#stage-mini-artist');
    if (!target) return;
    const actions: Action[] = [];
    const zh = getLanguage() === 'zh-CN';
    const addCopy = (icon: string, label: string, text?: string) => {
      if (!text?.trim()) return;
      actions.push({ icon, label, run: () => {
        void copyText(text).then(ok => this.notify(ok ? (zh ? '已复制' : 'Copied') : (zh ? '复制失败' : 'Copy failed')));
      } });
    };
    const selection = getSelection();
    if (selection && !selection.isCollapsed && target.contains(selection.anchorNode)) {
      addCopy('copy', zh ? '复制' : 'Copy', selection.toString().trim());
    }
    if (target.id === 'now-artwork') {
      const cover = stageLink('cover', this.player.current.cover);
      if (cover) {
        addCopy('link', zh ? '复制图片地址' : 'Copy image URL', cover);
        actions.push({ icon: 'external', label: zh ? '在浏览器中打开图片' : 'Open image in browser',
          run: () => this.openCover(cover) });
      }
    } else if (target.classList.contains('lyric-line')) {
      const lyrics = this.player.lyricsPanel;
      const line = lyrics.entry(target);
      if (line?.text) {
        const visible = [line.text];
        if (target.querySelector<HTMLElement>('.lyric-pronunciation')?.getClientRects().length) visible.push(line.pronunciation);
        if (target.querySelector<HTMLElement>('.lyric-translation')?.getClientRects().length) visible.push(line.translation);
        addCopy('lyrics', zh ? '复制该句歌词' : 'Copy lyric line', visible.join('\n'));
        if (line.pronunciation || line.translation) addCopy('music', zh ? '复制原文' : 'Copy original', line.text);
        addCopy('roman', zh ? '复制罗马音' : 'Copy romanization', line.pronunciation);
        addCopy('language', zh ? '复制翻译' : 'Copy translation', line.translation);
      }
      if (line && root.dataset.platform !== 'ios') {
        const copyMode = lyrics.copyMode;
        actions.push({
          icon: 'select',
          label: copyMode ? (zh ? '退出复制模式' : 'Exit copy mode') : (zh ? '进入复制模式' : 'Enter copy mode'),
          run: () => lyrics.setCopyMode(!copyMode),
        });
        if (lyrics.hasWordTiming) {
          actions.push({
            icon: 'highlight',
            label: lyrics.timed ? (zh ? '关闭逐字高亮' : 'Turn off word highlighting') :
              (zh ? '开启逐字高亮' : 'Turn on word highlighting'),
            run: () => lyrics.toggleWordHighlight(),
          });
        }
      }
    } else if (target.id === 'now-alias') {
      addCopy('text', zh ? '复制歌曲别名' : 'Copy alternate title', this.player.current.alias);
    } else if (target.id.endsWith('artist')) {
      addCopy('artist', zh ? '复制歌手名' : 'Copy artist', this.player.current.artist);
    } else if (target.id === 'now-album') {
      addCopy('album', zh ? '复制专辑名' : 'Copy album', target.textContent ?? '');
    } else {
      addCopy('music', zh ? '复制歌曲名' : 'Copy song name', this.player.current.title);
    }
    if (!actions.length) return;
    event.preventDefault();
    this.close();
    this.anchor = target;
    this.menu.setAttribute('aria-label', zh ? '播放页操作' : 'Player actions');
    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.dataset.icon = action.icon;
      button.textContent = action.label;
      button.addEventListener('click', () => { this.close(true); action.run(); });
      this.menu.append(button);
    }
    this.menu.hidden = false;
    const bounds = target.getBoundingClientRect();
    const x = event.clientX || bounds.left, y = event.clientY || bounds.bottom;
    this.menu.style.left = Math.max(6, Math.min(x, innerWidth - this.menu.offsetWidth - 6)) + 'px';
    this.menu.style.top = Math.max(6, Math.min(y, innerHeight - this.menu.offsetHeight - 6)) + 'px';
    this.menu.querySelector('button')?.focus({ preventScroll: true });
  }
}
