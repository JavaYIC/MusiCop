import { nextTick } from 'vue';
import { get } from './dom.js';
import './queue-panel.css';

export function bindQueuePanel(render: () => void, release: () => void, clear: () => void): void {
  const opener = get('show-queue');
  const dialog = get<HTMLDialogElement>('queue-dialog');
  const results = get('queue-results');
  const dismiss = get('close-queue');
  const confirm = get<HTMLDialogElement>('queue-confirm');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const outside = 'translateX(calc(100% + 48px))';
  const canSlide = () => !reduced.matches && getComputedStyle(dialog).getPropertyValue('--queue-slide').trim() === '1';
  let slide: Animation | undefined;
  let closing = false;

  opener.addEventListener('click', async () => {
    if (dialog.open) return;
    closing = false;
    // Make native dialog focus restoration consistent for pointer and keyboard activation.
    opener.focus({ preventScroll: true });
    dialog.showModal();
    opener.setAttribute('aria-expanded', 'true');
    render();
    await nextTick();
    if (!dialog.open || closing) return;
    const current = results.querySelector('.playing');
    if (current) current.scrollIntoView({ block: 'center', behavior: 'instant' });
    else results.scrollTop = dialog.scrollTop = 0;
    if (canSlide()) {
      slide = dialog.animate([{ transform: outside }, { transform: 'none' }],
        { duration: 400, easing: 'cubic-bezier(.2,.78,.24,1)' });
    }
  });

  function close() {
    if (!dialog.open || closing || confirm.open) return;
    if (!canSlide()) return dialog.close();
    closing = true;
    // An immediate Escape should retract from the current position without jumping.
    const from = getComputedStyle(dialog).transform;
    slide?.cancel();
    slide = dialog.animate([{ transform: from }, { transform: outside }],
      { duration: 230, easing: 'cubic-bezier(.4,0,.8,.45)', fill: 'forwards' });
    slide.onfinish = () => dialog.close();
  }

  dismiss.addEventListener('click', close);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX >= r.right || event.clientY < r.top || event.clientY >= r.bottom) close();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    slide?.cancel();
    slide = undefined;
    closing = false;
    opener.setAttribute('aria-expanded', 'false');
    release();
  });

  get('clear-queue').addEventListener('click', () => {
    if (closing || confirm.open) return;
    confirm.returnValue = '';
    confirm.showModal();
  });
  confirm.addEventListener('close', () => {
    if (!dialog.open || confirm.returnValue !== 'clear') return;
    clear();
    dismiss.focus({ preventScroll: true });
  });
}
