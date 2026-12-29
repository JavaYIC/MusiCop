import { extractCoverColors } from '../../shared/palette-extract.js';

self.onmessage = ({ data }: MessageEvent<{ id: number; sample: Uint8ClampedArray }>) => {
  self.postMessage({ id: data.id, colors: extractCoverColors(data.sample) });
};
