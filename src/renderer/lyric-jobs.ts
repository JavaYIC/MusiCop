import { shallowRef } from 'vue';
import type { LyricPreferences, RendererMusicApi } from '../shared/contracts.js';
import type { GenerationAction, GenerationInput, GenerationStatus } from '../shared/lyric-generation.js';
import type { LyricsPanel } from './lyrics.js';
import { get } from './dom.js';
import { localize, t, type MessageKey } from './i18n.js';

export type TaskCommand = 'engine' | 'library' | 'cancel' | 'manual';
export type TaskView = GenerationStatus & { queued: number; choosing: boolean; canGenerate: boolean };

export function jobMessage(status: GenerationStatus): MessageKey {
  switch (status.state) {
    case 'running': return status.phase === 'alignment' ? 'lyrics.alignment' :
      status.phase === 'separation' ? 'lyrics.separation' : 'lyrics.generationBusy';
    case 'failed': return status.error === 'runtime' ? 'lyrics.runtimeError' :
      status.error === 'audio' ? 'lyrics.audioError' : 'lyrics.generationError';
    case 'cancelled': return 'lyrics.cancelled';
    case 'completed': return 'lyrics.completed';
    default: return status.configured ? 'lyrics.engineReady' : 'lyrics.engineMissing';
  }
}

export function lyricJobs(
  api: RendererMusicApi, panel: LyricsPanel, preferences: () => LyricPreferences,
  notify: (message: string) => void, refresh: () => void,
) {
  const view = shallowRef<TaskView>();
  const invoke = api.lyricGeneration;
  const button = get<HTMLButtonElement>('generate-words');
  const queue: GenerationInput[] = [];
  let current: GenerationInput | undefined;
  let status: GenerationStatus = { configured: false, libraryConfigured: false, state: 'idle' };
  let choosing = false;
  let timer = 0;
  const sameTrack = (a: GenerationInput, b: Pick<GenerationStatus, 'id' | 'source'>) =>
    a.id === b.id && a.source === b.source;
  const automatic = () => preferences().timedLyrics && preferences().automaticLyrics &&
    status.configured && status.libraryConfigured;

  function render() {
    if (!invoke) return;
    const busy = status.state === 'running';
    button.hidden = !current;
    button.disabled = busy || choosing;
    localize(button, busy ? 'lyrics.activeTask' : 'lyrics.generate');
    view.value = { ...status, queued: queue.length, choosing, canGenerate: !!current };
  }

  function advance() {
    window.clearTimeout(timer);
    if (choosing) return;
    if (status.state === 'running') {
      timer = window.setTimeout(() => void run({ type: 'status' }), 1100);
    } else if (automatic() && queue.length) {
      void run({ type: 'automatic', input: queue.shift()! });
    }
  }

  let checking = false;
  async function run(action: GenerationAction) {
    if (!invoke || choosing) return;
    if (action.type === 'status' && checking) return;
    if (action.type === 'status') checking = true;
    window.clearTimeout(timer);
    choosing = action.type !== 'status';
    render();
    const previous = status;
    try {
      const reply = await invoke(action);
      if (action.type === 'status' && (choosing || previous !== status)) return;
      const { yrc, ...next } = reply;
      status = next;
      const finished = previous.state === 'running' && status.state === 'completed';
      if (yrc && 'input' in action) panel.applyGenerated(action.input, yrc);
      if (finished && current && sameTrack(current, status)) {
        const input = current;
        const result = await invoke({ type: 'lookup', input });
        if (result.yrc) panel.applyGenerated(input, result.yrc);
      }
      if (finished || yrc) refresh();
      if (finished || (status.state === 'failed' && action.type !== 'automatic') ||
          (status.state === 'cancelled' && previous.state === 'running')) notify(t(jobMessage(status)));
    } catch {
      status = { ...previous, state: 'failed', error: 'pipeline' };
      notify(t('lyrics.generationError'));
    } finally {
      if (action.type === 'status') checking = false;
      else choosing = false;
      render();
      advance();
    }
  }

  async function command(type: TaskCommand) {
    if (type !== 'manual') return run({ type });
    if (!current || !preferences().timedLyrics) return;
    const input = current;
    if (!status.configured) await run({ type: 'engine' });
    if (status.configured && current === input) await run({ type, input });
  }

  if (invoke) {
    button.addEventListener('click', () => void command('manual'));
    let lastLookup: GenerationInput | undefined;
    panel.onGenerationInput = input => {
      current = input;
      if (input && status.state === 'completed' && sameTrack(input, status) &&
          (!lastLookup || !sameTrack(input, lastLookup) || input.primary !== lastLookup.primary)) {
        lastLookup = input;
        void invoke({ type: 'lookup', input }).then(result => {
          if (result.yrc && current === input) {
            panel.applyGenerated(input, result.yrc);
            refresh();
          }
        }).catch(() => {});
      }
      if (status.state !== 'completed') lastLookup = undefined;
      if (!preferences().automaticLyrics) queue.length = 0;
      render();
      advance();
    };
    const audio = get<HTMLAudioElement>('audio');
    // Capture before Player advances the queue. Played ranges exclude skipped parts.
    audio.addEventListener('ended', () => {
      if (!current || !audio.ended || !automatic() || !Number.isFinite(audio.duration) ||
          Math.abs(current.durationMs - audio.duration * 1000) > 3000 || queue.length >= 12 ||
          (status.state === 'running' && sameTrack(current, status)) ||
          queue.some(item => sameTrack(item, current!))) return;
      const played = audio.played;
      let heard = 0;
      for (let i = 0; i < played.length; i++) heard += played.end(i) - played.start(i);
      if (heard < audio.duration - Math.min(1.5, audio.duration * 0.02)) return;
      queue.push(current);
      render();
      advance();
    }, true);
    void run({ type: 'status' });
  }
  return { view, command };
}
