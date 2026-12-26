import type { RendererMusicApi, Song } from '../../shared/contracts.js';
import { get } from '../dom.js';
import { getLanguage, onLanguageChange } from '../i18n.js';

export class SongComments {
  private readonly button = get('now-comments');
  private readonly dialog = document.createElement('dialog');
  private readonly heading = document.createElement('h2');
  private readonly close = document.createElement('button');
  private readonly status = document.createElement('p');
  private readonly list = document.createElement('ol');
  private song?: Song;
  private ticket = 0;

  constructor(private readonly api: RendererMusicApi) {
    this.dialog.id = 'stage-comments';
    this.dialog.className = 'dialog';
    this.heading.id = 'stage-comments-title';
    this.dialog.setAttribute('aria-labelledby', this.heading.id);
    this.button.setAttribute('aria-controls', this.dialog.id);
    const head = document.createElement('header');
    this.close.type = 'button';
    this.close.className = 'icon-button stage-icon';
    head.append(this.heading, this.close);
    this.status.setAttribute('role', 'status');
    this.dialog.append(head, this.status, this.list);
    document.body.append(this.dialog);
    this.button.addEventListener('click', () => void this.show());
    this.close.addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => {
      this.ticket++;
      this.list.replaceChildren();
      this.status.textContent = '';
    });
    this.dialog.addEventListener('click', event => {
      if (event.target !== this.dialog) return;
      const box = this.dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) {
        this.dialog.close();
      }
    });
    this.labels();
    onLanguageChange(() => this.labels());
  }

  setTrack(song: Song | undefined, hidden: boolean): void {
    const enabled = !hidden && song?.source === 'netease' && /^\d{1,20}$/.test(song.id);
    if (this.dialog.open && (!enabled || song?.id !== this.song?.id)) this.dialog.close();
    this.button.hidden = !enabled;
    this.song = song;
  }

  private labels(): void {
    const zh = getLanguage() === 'zh-CN';
    this.button.title = zh ? '歌曲评论' : 'Track comments';
    this.button.setAttribute('aria-label', this.button.title);
    this.close.title = zh ? '关闭评论' : 'Close comments';
    this.close.setAttribute('aria-label', this.close.title);
  }

  private async show(): Promise<void> {
    if (!this.song || this.button.hidden || this.dialog.open) return;
    const ticket = ++this.ticket;
    const zh = getLanguage() === 'zh-CN';
    this.heading.textContent = this.button.title + ' · ' + this.song.title;
    this.status.textContent = zh ? '正在加载公开评论…' : 'Loading public comments…';
    this.dialog.showModal();
    try {
      const comments = await this.api.songComments(this.song.id);
      if (!this.dialog.open || ticket !== this.ticket) return;
      this.status.textContent = comments.length ? '' : (zh ? '暂无公开评论' : 'No public comments');
      for (const { author, body, likes } of comments) {
        const row = document.createElement('li');
        const by = document.createElement('strong');
        by.textContent = author || (zh ? '听众' : 'Listener');
        const count = document.createElement('span');
        count.textContent = likes ? (zh ? likes + ' 赞' : likes + ' likes') : '';
        const text = document.createElement('p');
        text.textContent = body;
        row.append(by, count, text);
        this.list.append(row);
      }
    } catch {
      if (this.dialog.open && ticket === this.ticket) {
        this.status.textContent = zh ? '暂时无法读取公开评论，请稍后再试。' : 'Public comments are unavailable. Try again later.';
      }
    }
  }
}
