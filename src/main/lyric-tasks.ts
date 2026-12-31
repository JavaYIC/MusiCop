import { dialog, type BrowserWindow } from 'electron';
import type { UiAppearance } from '../shared/contracts.js';
import { generationAudioExtensions, type GenerationApi } from '../shared/lyric-generation.js';
import { LyricGeneration, validGenerationInput } from './lyric-generation.js';

// Renderers can request a native picker, never supply executable or audio paths.
export function lyricTaskHandler(
  engine: LyricGeneration, owner: () => BrowserWindow | null,
  settings: () => UiAppearance, language: () => string,
): GenerationApi['lyricGeneration'] {
  let choosing = false;
  const automatic = () => settings().timedLyrics !== false && settings().automaticLyrics === true;
  return async action => {
    if (action?.type === 'status') return engine.status();
    if (action?.type === 'cancel') {
      await engine.cancelAndWait();
      return engine.status();
    }
    const window = owner();
    if (!window || !action) throw new Error('Missing generation request');
    const { type } = action;
    if (type === 'lookup' || type === 'automatic' || type === 'manual' || type === 'pick') {
      if (!validGenerationInput(action.input)) return { ...engine.status(), state: 'failed', error: 'input' };
      const { source, id, primary } = action.input;
      const yrc = await engine.lookup(source, id, primary);
      if (type === 'lookup' || yrc) return { ...engine.status(), yrc };
    }
    if (choosing || engine.busy) return engine.status();
    if (type === 'manual') return engine.start(action.input);
    choosing = true;
    try {
      const zh = language() === 'zh-CN';
      if (type === 'automatic') {
        if (!automatic()) return engine.status();
        const file = await engine.findLocal(action.input);
        if (!automatic() || window.isDestroyed()) return engine.status();
        if (!file) return { ...engine.status(), state: 'failed', error: 'audio' };
        return engine.start(action.input, file);
      }
      if (type === 'engine' || type === 'library') {
        const title = type === 'engine'
          ? (zh ? '仅选择可信的 SOFA 目录，生成时会运行其中的 Python 程序' : 'Select a trusted SOFA folder. Its Python code will run during alignment.')
          : (zh ? '选择本地音乐目录' : 'Select a local music folder');
        const result = await dialog.showOpenDialog(window, { title, properties: ['openDirectory'] });
        if (result.canceled || !result.filePaths[0] || window.isDestroyed()) return engine.status();
        return type === 'engine' ? engine.configure(result.filePaths[0]) : engine.configureLibrary(result.filePaths[0]);
      }
      if (type !== 'pick') throw new Error('Unknown generation request');
      const previous = engine.status();
      if (previous.state !== 'failed' || previous.error !== 'audio' ||
          previous.source !== action.input.source || previous.id !== action.input.id) return previous;
      const result = await dialog.showOpenDialog(window, {
        title: (zh ? '选择同一版本的本地音频 · ' : 'Choose the matching recording · ') +
          action.input.title.replace(/[\u0000-\u001f]/gu, ' ').slice(0, 100),
        properties: ['openFile'], filters: [{ name: zh ? '音频' : 'Audio', extensions: generationAudioExtensions }],
      });
      if (result.canceled || !result.filePaths[0] || window.isDestroyed()) return { ...previous, state: 'cancelled' };
      return engine.start(action.input, result.filePaths[0]);
    } finally { choosing = false; }
  };
}
