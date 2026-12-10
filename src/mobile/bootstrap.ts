import './mobile.css';
import { createMobileMusicApi } from './music-api.js';

export async function initializeMobile(): Promise<void> {
  document.documentElement.dataset.platform = 'ios';
  window.music = createMobileMusicApi();
}
