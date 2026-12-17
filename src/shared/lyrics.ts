export interface TimedLine {
  time: number;
  text: string;
}

const offsetPattern = /^\[offset\s*:\s*([+-]?\d{1,9})\]$/im;
const metadataPattern = /^\[[a-z]+:[^\]]*\]\s*$/i;

export function readLrc(lrc: string): { timed: TimedLine[]; plain: string[] } {
  const offset = Number(lrc.match(offsetPattern)?.[1] ?? 0) / 1000;
  const timed: TimedLine[] = [];
  const plain: string[] = [];
  let textSize = 0;
  for (const value of lrc.split(/\r?\n/)) {
    const line = value.trim();
    if (!line || metadataPattern.test(line)) continue;
    const pattern = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    const text = line.replace(pattern, '').trim();
    let hasStamp = false;
    for (const stamp of line.matchAll(pattern)) {
      hasStamp = true;
      const fraction = stamp[3] ? Number('0.' + stamp[3]) : 0;
      const time = Math.max(0, Number(stamp[1]) * 60 + Number(stamp[2]) + fraction + offset);
      timed.push({ time, text });
      textSize += text.length;
      if (timed.length > 10_000 || textSize > 1_000_000) throw new Error('Lyrics too large');
    }
    if (!hasStamp && text) plain.push(text);
    if (plain.length > 10_000) throw new Error('Lyrics too large');
  }
  return { timed: timed.sort((a, b) => a.time - b.time), plain };
}

// Calls are made in timestamp order. Equal timestamps (common in translations)
// must not prevent a later line from being reached.
export function alignLyrics(lines: TimedLine[]): (time: number) => string {
  let index = 0;
  return time => {
    while (lines[index + 1] && Math.abs(lines[index + 1].time - time) <= Math.abs(lines[index].time - time)) index++;
    const match = lines[index];
    return match && Math.abs(match.time - time) <= 0.25 ? match.text : '';
  };
}
