import { shallowRef } from 'vue';
import type { LyricPreferences, RendererMusicApi, Song } from '../shared/contracts.js';
import { readLrc } from '../shared/lyrics.js';
import { attachTiming, readYrc } from '../shared/timed-lyrics.js';
import type { GenerationAction, GenerationInput, GenerationStatus } from '../shared/lyric-generation.js';
import type { LyricsPanel } from './lyrics.js';
import { get } from './dom.js';
import { t, type MessageKey } from './i18n.js';

export type TaskCommand = 'engine' | 'library' | 'cancel' | 'manual' | 'pick';
export type TaskView = GenerationStatus & { queued: number; choosing: boolean; canGenerate: boolean; fallback?: string };

export function jobMessage(status: GenerationStatus): MessageKey {
  switch (status.state) {
    case 'running': return status.phase === 'alignment' ? 'lyrics.alignment' :
      status.phase === 'separation' ? 'lyrics.separation' :
      status.phase === 'fetching' ? 'lyrics.fetching' : 'lyrics.generationBusy';
    case 'failed': return status.error === 'runtime' ? 'lyrics.runtimeError' :
      status.error === 'audio' ? 'lyrics.audioError' : 'lyrics.generationError';
    case 'cancelled': return 'lyrics.cancelled';
    case 'completed': return status.method === 'import' ? 'lyrics.imported' : 'lyrics.completed';
    default: return status.configured ? 'lyrics.engineReady' : 'lyrics.engineMissing';
  }
}

export function lyricJobs(
  api: RendererMusicApi, panel: LyricsPanel, preferences: () => LyricPreferences,
  notify: (message: string, action?: { label: string; run: () => void }) => void, refresh: () => void,
) {
  const view = shallowRef<TaskView>();
  const invoke = api.lyricGeneration;
  const queue: GenerationInput[] = [];
  let current: GenerationInput | undefined;
  let requested: GenerationInput | undefined;
  let status: GenerationStatus = { configured: false, libraryConfigured: false, state: 'idle' };
  let choosing = false;
  let preparing = false;
  let timer = 0;
  const sameTrack = (a: GenerationInput, b: Pick<GenerationStatus, 'id' | 'source'>) =>
    a.id === b.id && a.source === b.source;
  const automatic = () => preferences().timedLyrics && preferences().automaticLyrics &&
    status.configured && status.libraryConfigured;
  const fallback = () => requested && status.state === 'failed' && status.error === 'audio' &&
    sameTrack(requested, status) ? requested : undefined;

  function render() {
    if (!invoke) return;
    view.value = { ...status, queued: queue.length, choosing: choosing || preparing,
      canGenerate: !!current, fallback: fallback()?.title };
  }

  function advance() {
    window.clearTimeout(timer);
    if (choosing || preparing) return;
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
    if (action.type === 'manual' || action.type === 'pick') requested = action.input;
    else if (action.type !== 'status') requested = undefined;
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
      const missing = fallback();
      if (yrc && action.type === 'manual') notify(t('track.hasWords'));
      else if (missing) {
        notify(t('lyrics.audioError'), { label: t('lyrics.pick'), run: () => {
          if (fallback() === missing) void command('pick');
        } });
      } else if (status.state === 'failed' && status.error === 'runtime' && action.type === 'manual') {
        const input = action.input;
        notify(t('lyrics.engineMissing'), { label: t('lyrics.engine'), run: () => {
          if (requested !== input || choosing || engineRunning()) return;
          void run({ type: 'engine' }).then(() => {
            if (status.configured && !engineRunning()) void run({ type: 'manual', input });
          });
        } });
      } else if (finished || (status.state === 'failed' && action.type !== 'automatic') ||
          (status.state === 'cancelled' && previous.state === 'running') ||
          (requested && status.state === 'running' && previous.state !== 'running')) notify(t(jobMessage(status)));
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
    if (type === 'pick') {
      const input = fallback();
      if (input && !preparing) await run({ type, input });
      return;
    }
    if (type !== 'manual') return run({ type });
    if (!current || !preferences().timedLyrics) return;
    await run({ type, input: current });
  }

  async function save(song: Song) {
    if (!api.saveLyrics) return;
    try {
      const result = await api.saveLyrics(song.source, song.id, [song.title, song.artist].filter(Boolean).join(' - '));
      if (result !== 'cancelled') notify(t(result === 'empty' ? 'track.noLrc' : 'track.savedLrc'));
    } catch { notify(t('track.lrcFailure')); }
  }

  // The context menu can target a different song from the one currently
  // playing. Leave the player's input, automatic queue and playback alone.
  async function generate(song: Song, valid: () => boolean) {
    if (!invoke || preparing || choosing || engineRunning() ||
        !['netease', 'plugin', 'local'].includes(song.source) || !song.durationMs) return;
    preparing = true;
    render();
    try {
      const { primary, yrc, generatedYrc } = await api.lyrics(song.source, song.id);
      if (!valid()) return;
      const { source, id, title, artist, durationMs } = song;
      const input = { source, id, title, artist, durationMs, primary };
      const { timed } = readLrc(primary);
      if (!timed.some(line => line.text)) return notify(t('track.noTiming'));
      if ([yrc, generatedYrc].some(words => words && attachTiming(timed, readYrc(words)).some(line => line.words.length))) {
        if (generatedYrc) {
          panel.applyGenerated(input, generatedYrc);
          refresh();
        }
        return notify(t('track.hasWords'));
      }
      if (!engineRunning() && !choosing) await run({ type: 'manual', input });
    } catch {
      if (valid()) notify(t('lyrics.generationError'));
    } finally {
      preparing = false;
      render();
      advance();
    }
  }
  function engineRunning() { return status.state === 'running'; }

  if (invoke) {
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
  return { view, command, save, generate };
}
