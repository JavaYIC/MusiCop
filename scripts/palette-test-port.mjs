import { randomInt } from 'node:crypto';
import { once } from 'node:events';

// Some Windows systems allocate dynamic ports starting at 1024, including ports
// rejected by fetch. Reserve a high loopback port without changing OS settings.
export async function reservePalettePort(blocker) {
  for (let i = 0; i < 3; i++) {
    try {
      blocker.listen(randomInt(49152, 65536), '127.0.0.1');
      await once(blocker, 'listening');
      return blocker.address().port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || i === 2) throw error;
    }
  }
}
