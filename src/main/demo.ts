import type { Playlist, Song, Lyrics } from '../shared/contracts.js';

const demo = [
  {
    id: 'morning',
    title: '晨间来信',
    durationMs: 24000,
    lines: ['信箱里藏着一束光', '风把纸页吹得很轻', '我把远处写成一句话', '送给还没醒来的你'],
  },
  {
    id: 'shore',
    title: '潮线',
    durationMs: 24000,
    lines: ['水退到石头的边缘', '留下几道浅浅的线', '等潮声再次来到身边', '再把这些脚印收起'],
  },
  {
    id: 'lantern',
    title: '街角留灯',
    durationMs: 24000,
    lines: ['路灯照着半截石阶', '晚归的人把伞收起', '等最后一扇窗关上', '街角还有一盏灯'],
  },
];

export const demoSongs: Song[] = demo.map(({ id, title, durationMs }) => ({
  id,
  source: 'demo',
  title,
  artist: 'MusiCop',
  album: '离线样曲',
  durationMs,
}));

export const demoPlaylist: Playlist = {
  id: 'offline',
  source: 'demo',
  name: '离线样曲',
  trackCount: demoSongs.length,
};

export function demoLyrics(id: string): Lyrics {
  const song = demo.find((item) => item.id === id);
  if (!song) throw new Error('找不到这首离线样曲。');
  return {
    primary: song.lines.map((line, index) => '[00:' + String(index * 6).padStart(2, '0') + '.00]' + line).join('\n'),
    translated: '',
  };
}

export function demoStream(id: string): string {
  if (!demo.some((item) => item.id === id)) throw new Error('找不到这首离线样曲。');
  return 'app://player/demo/' + id + '.wav';
}
