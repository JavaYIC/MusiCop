import type { StageSettings } from '../../shared/refined.js';

const curves = {
  smooth: 'cubic-bezier(.2,.65,.22,1)',
  sharp: 'cubic-bezier(.72,0,.16,1)',
  lazy: 'cubic-bezier(.28,.1,.26,1)',
  easeout: 'cubic-bezier(0,0,.58,1)',
};

export class LyricMotion {
  private painted = new Set<HTMLElement>();
  private animations: Animation[] = [];
  private approaching?: number;
  private resume?: number;
  private manual = false;

  constructor(private readonly viewport: HTMLElement, private readonly resumeSync: () => void) {
    const pause = () => {
      this.manual = true;
      this.stop();
      clearTimeout(this.resume);
      this.resume = window.setTimeout(() => {
        this.manual = false;
        this.resumeSync();
      }, 3500);
    };
    viewport.addEventListener('wheel', pause, { passive: true });
    viewport.addEventListener('touchmove', pause, { passive: true });
    viewport.addEventListener('pointerdown', event => {
      if (event.target === viewport) pause();
    });
  }

  private stop(): void {
    for (const anim of this.animations) anim.cancel();
    this.animations = [];
    this.approaching = undefined;
  }

  get preparing(): boolean { return this.approaching !== undefined; }

  reset(): void {
    this.stop();
    clearTimeout(this.resume);
    this.manual = false;
    this.painted.clear();
  }

  // Limit style writes and animations to the neighborhood of the playing line.
  paint(lines: HTMLElement[], index: number, options: Readonly<StageSettings>): void {
    const next = new Set<HTMLElement>();
    const effects = options['lyric-rotate'] || options['lyric-blur'] || options['lyric-fade'] || options['lyric-zoom'];
    if (effects && index >= 0) {
      for (let i = Math.max(0, index - 14); i <= Math.min(lines.length - 1, index + 14); ++i) {
        const line = lines[i];
        const delta = i - index;
        const distance = Math.abs(delta);
        const curvature = options['rotate-curvature'] / 25;
        const angle = Math.max(-35, Math.min(35, delta * 3 * curvature));
        const scale = options['lyric-zoom'] ? Math.max(0.78, 1 - distance * 0.06) : 1;
        line.style.setProperty('--line-tilt', (options['lyric-rotate'] ? angle : 0) + 'deg');
        line.style.setProperty('--line-scale', String(scale));
        line.style.setProperty('--line-fade', String(Math.max(0.17, 1 - distance * 0.16)));
        line.style.setProperty('--line-blur', Math.min(3, distance * 0.55) + 'px');
        next.add(line);
      }
    }
    for (const old of this.painted) {
      if (!next.has(old)) for (const key of ['tilt', 'scale', 'fade', 'blur']) old.style.removeProperty('--line-' + key);
    }
    this.painted = next;
  }

  // Move the viewport before the attack. Never advance the active lyric,
  // translation, word clock or click target while moving to the next line.
  approach(lines: HTMLElement[], index: number, options: Readonly<StageSettings>, remainingMs: number,
    lineMs: number, silenceMs: number): void {
    if (this.manual || this.approaching === index || remainingMs <= 0) return;
    const curve = options['lyric-animation-timing'];
    const lead = Math.min(durationMs(curve), lineMs * .4, Math.max(160, silenceMs));
    if (remainingMs > lead || this.viewport.querySelector('button:focus-visible') ||
        this.viewport.classList.contains('copy-mode') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.center(lines, index, options, true, remainingMs);
  }

  center(lines: HTMLElement[], index: number, options: Readonly<StageSettings>, animate: boolean,
    remainingMs?: number): void {
    const box = this.viewport, line = lines[index];
    if (!animate || (remainingMs === undefined && this.preparing)) this.stop();
    if (this.manual || !line || !box.clientHeight || box.classList.contains('copy-mode')) return;
    const originalTop = box.scrollTop;
    const anchor = Number(options['current-lyric-alignment-percentage']) / 100;
    const destination = line.offsetTop + line.offsetHeight / 2 - box.clientHeight * anchor;
    if (Math.abs(destination - originalTop) < 1) return;
    // In a short viewport a wrapped verse can fill the entire panel.
    // Don't push its last word out of view while it can still be sung.
    if (remainingMs !== undefined && (Math.abs(destination - originalTop) > box.clientHeight ||
        (index > 0 && lines[index - 1].offsetTop < destination && lines[index - 1].classList.contains('active') &&
          lines[index - 1].querySelector('.timed-active .singing')))) return;
    this.stop();
    if (remainingMs !== undefined) this.approaching = index;
    box.scrollTop = destination;
    const delta = box.scrollTop - originalTop;
    if (!animate || !delta || Math.abs(delta) > box.clientHeight ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const curve = options['lyric-animation-timing'];
    const duration = remainingMs ?? durationMs(curve);
    const radius = Math.min(55, Math.ceil(box.clientHeight / 20) + 2);
    for (let i = Math.max(0, index - radius); i <= Math.min(lines.length - 1, index + radius); ++i) {
      const stagger = options['lyric-stagger'] ? Math.min(8, Math.max(0, (i - index) * Math.sign(delta) + 2)) * 26 : 0;
      const delay = remainingMs === undefined ? stagger : Math.min(stagger, duration / 4);
      this.animations.push(lines[i].animate(
        [{ translate: '0 ' + delta + 'px' }, { translate: '0 0px' }],
        { duration: remainingMs === undefined ? duration : duration - delay, delay, fill: 'backwards', easing: curves[curve] },
      ));
    }
  }
}

function durationMs(curve: StageSettings['lyric-animation-timing']): number {
  return curve === 'sharp' ? 340 : curve === 'lazy' ? 650 : 490;
}
