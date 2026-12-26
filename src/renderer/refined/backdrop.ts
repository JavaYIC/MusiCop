import { fluidRates, stageDefaults, type StageSettings } from '../../shared/refined.js';
import { get } from '../dom.js';

export class Backdrop {
  private readonly root = document.documentElement;
  private readonly image = get<HTMLImageElement>('now-cover');
  private readonly canvas = get<HTMLCanvasElement>('stage-fluid');
  private readonly context = this.canvas.getContext('2d', { alpha: true });
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private options: Readonly<StageSettings> = stageDefaults;
  private visible = false;
  private playing = false;
  private frame = 0;
  private last = 0;
  private phase = 0;

  constructor() {
    this.image.addEventListener('load', () => this.paint());
    this.image.addEventListener('error', () => this.paint());
    this.reduced.addEventListener('change', () => this.refresh());
    document.addEventListener('visibilitychange', () => this.refresh());
  }

  apply(s: Readonly<StageSettings>): void {
    const previous = this.options;
    this.options = s;
    const kind = s['background-type'];
    const vars = this.root.style;
    const dim = kind === 'none' ? s['bg-dim-for-none-bg-mask'] : kind === 'gradient' ? s['bg-dim-for-gradient-bg'] :
      kind === 'fluid' ? s['bg-dim-for-fluid-bg'] : kind === 'solid' ? 0 : s['bg-dim'];
    const blur = kind === 'none' ? s['bg-blur-for-none-bg-mask'] : kind === 'fluid' ?
      2 ** s['fluid-blur'] : kind === 'blur' ? s['bg-blur'] : 0;
    vars.setProperty('--stage-blur', blur + 'px');
    vars.setProperty('--stage-dim', String(dim / 100));
    vars.setProperty('--stage-opacity', String(1 - s['bg-opacity'] / 100));
    this.root.dataset.stageBackground = kind;
    this.root.classList.toggle('gradient-in-motion', s['gradient-bg-dynamic']);
    if (kind !== previous['background-type'] || previous['static-fluid'] !== s['static-fluid'] ||
      previous['fluid-max-framerate'] !== s['fluid-max-framerate']) this.refresh();
  }

  update(visible: boolean, playing: boolean): void {
    if (this.visible === visible && playing === this.playing) return;
    this.visible = visible;
    this.playing = playing;
    this.refresh();
  }

  private refresh(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = this.last = 0;
    const animate = this.visible && this.playing && !document.hidden && !this.reduced.matches;
    this.root.classList.toggle('background-running', animate);
    if (!this.visible || document.hidden || this.options['background-type'] !== 'fluid' || !this.context) return;
    this.paint();
    if (animate && !this.options['static-fluid']) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  private readonly tick = (now: number): void => {
    const minInterval = 1000 / fluidRates[this.options['fluid-max-framerate']];
    const elapsed = now - this.last;
    if (!this.last || elapsed + 0.5 >= minInterval) {
      if (this.last) this.phase += Math.min(elapsed, 250) / 1000;
      this.last = now;
      this.paint();
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  // Paint a small, blurred field using different crops of the current cover.
  // No image bytes or pixel data are read back from the canvas.
  private paint(): void {
    const ctx = this.context;
    if (!ctx || !this.visible || this.options['background-type'] !== 'fluid' || document.hidden) return;
    const { width, height } = this.canvas;
    ctx.clearRect(0, 0, width, height);
    const cover = this.image;
    if (!cover.complete || !cover.naturalWidth || cover.hidden) return;
    const t = this.phase;
    const w = cover.naturalWidth / 2, h = cover.naturalHeight / 2;
    ctx.globalAlpha = .65;
    for (let i = 0; i < 4; i++) {
      const angle = i * Math.PI / 2 + t * .12;
      const x = width * (.5 + .32 * Math.cos(angle));
      const y = height * (.5 + .31 * Math.sin(angle + .5 * Math.sin(t * .16)));
      const size = width * (.88 + Math.sin(angle * 3) * .14);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((i % 2 ? -1 : 1) * (angle + t * .09));
      ctx.drawImage(cover, (i % 2) * w, Math.floor(i / 2) * h, w, h, -size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }
}
