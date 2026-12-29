import { contextBridge, ipcRenderer } from 'electron';
import type { PaletteHudApi, PaletteHudFrame } from '../shared/palette.js';

const api: PaletteHudApi = {
  subscribe(listener) {
    const receive = (_event: Electron.IpcRendererEvent, frame: PaletteHudFrame) => listener(frame);
    ipcRenderer.on('palette-hud:frame', receive);
    return () => ipcRenderer.removeListener('palette-hud:frame', receive);
  },
  copy: hex => ipcRenderer.invoke('palette-hud:copy', hex),
  drag: phase => ipcRenderer.send('palette-hud:drag', phase),
};
contextBridge.exposeInMainWorld('paletteHud', Object.freeze(api));
