import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopLyricsState, DesktopOffsetChange } from '../shared/contracts.js';

contextBridge.exposeInMainWorld('desktopLyrics', Object.freeze({
  state: (): Promise<DesktopLyricsState | undefined> => ipcRenderer.invoke('desktop-lyrics:state'),
  onState: (listener: (state: DesktopLyricsState) => void): (() => void) => {
    const receive = (_event: Electron.IpcRendererEvent, state: DesktopLyricsState) => listener(state);
    ipcRenderer.on('desktop-lyrics:state', receive);
    return () => ipcRenderer.removeListener('desktop-lyrics:state', receive);
  },
  adjust: (change: DesktopOffsetChange): Promise<void> => ipcRenderer.invoke('desktop-lyrics:offset', change),
  close: (): Promise<void> => ipcRenderer.invoke('desktop-lyrics:close'),
}));
