import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const rate = 24000;
const seconds = 24;
const scores = [
  { id: 'morning', beat: 0.375, roots: [48, 45, 41, 43], melody: [72, 76, 79, 76, 74, 72, 67, 69, 72, 76, 81, 79, 76, 74, 72, 71] },
  { id: 'shore', beat: 0.5, roots: [45, 41, 48, 43], melody: [69, 72, 76, 74, 72, 69, 67, 64, 65, 69, 72, 74, 79, 76, 74, 72] },
  { id: 'lantern', beat: 0.375, roots: [46, 41, 43, 48], melody: [70, 74, 77, 74, 72, 69, 65, 67, 70, 72, 74, 79, 77, 74, 72, 70] },
];

function tone(samples, pitch, start, duration, level) {
  const offset = Math.round(start * rate);
  const length = Math.min(Math.round(duration * rate), samples.length - offset);
  const radians = Math.PI * 2 * 440 * 2 ** ((pitch - 69) / 12);
  for (let step = 0; step < length; step++) {
    const time = step / rate;
    const envelope = Math.min(time / 0.014, 1) * Math.exp(-3.8 * time) *
      Math.min((length - step) / (0.05 * rate), 1);
    const phase = radians * time;
    const note = Math.sin(phase) + 0.19 * Math.sin(phase * 2) + 0.07 * Math.sin(phase * 3);
    samples[offset + step] += level * envelope * note;
  }
}

function encodeWav(samples) {
  const file = Buffer.alloc(44 + samples.length * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(samples.length * 2, 40);
  for (let index = 0; index < samples.length; index++) {
    const fadeOut = Math.min(1, (samples.length - index) / (rate * 0.45));
    file.writeInt16LE(Math.round(Math.tanh(samples[index]) * fadeOut * 32767), 44 + index * 2);
  }
  return file;
}

export function writeDemos(directory) {
  mkdirSync(directory, { recursive: true });
  for (const { id, beat, roots, melody } of scores) {
    const samples = new Float32Array(seconds * rate);
    for (let index = 0; index * beat < seconds; index++) {
      const time = index * beat;
      const root = roots[Math.floor(index / 8) % roots.length];
      if (index % 4 === 0) tone(samples, root, time, beat * 2.8, 0.19);
      if (index % 4 === 2) tone(samples, root + 19, time, beat * 1.8, 0.11);
      const lead = melody[index % melody.length];
      tone(samples, lead, time, beat * 1.9, index % 2 ? 0.12 : 0.20);
      tone(samples, lead, time + 0.16, beat * 1.2, 0.025);
    }
    writeFileSync(path.join(directory, id + '.wav'), encodeWav(samples));
  }
}
