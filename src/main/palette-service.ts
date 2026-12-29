import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  paletteEvents, paletteHost, paletteJson, palettePath, palettePort, type PaletteStatus,
} from '../shared/palette.js';

const empty = paletteJson([])!;
const streamLimit = 32;

function allowedOrigin(origin: string): boolean {
  if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin) ||
      /^moz-extension:\/\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(origin)) return true;
  const parsed = URL.parse(origin);
  return !!parsed && origin === parsed.origin && ['http:', 'https:'].includes(parsed.protocol) &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
}

export class PaletteService {
  private phase: PaletteStatus = 'off';
  private snapshot = empty;
  private active?: Server;
  private retry?: NodeJS.Timeout;
  private pulse?: NodeJS.Timeout;
  private readonly streams = new Set<ServerResponse>();

  constructor(
    private readonly notify: (status: PaletteStatus) => void,
    private readonly port: number = palettePort,
    private readonly delays: readonly number[] = [1000, 2000, 4000, 8000, 15000],
  ) {}

  get status(): PaletteStatus { return this.phase; }

  private update(status: PaletteStatus): void {
    if (status === this.phase) return;
    this.phase = status;
    this.notify(status);
  }

  start(): void {
    if (this.active) return;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.listen(0);
  }

  private listen(attempt: number): void {
    const server = createServer({ headersTimeout: 10000, requestTimeout: 10000, maxHeaderSize: 8192 });
    server.on('request', (req, res) => {
      if (server === this.active) this.respond(req, res);
      else res.destroy();
    });
    this.active = server;
    server.maxConnections = streamLimit + 16;
    server.on('error', (error: NodeJS.ErrnoException) => {
      if (server !== this.active) return;
      this.shutdown();
      if (error.code !== 'EADDRINUSE') return this.update('unavailable');
      const delay = this.delays[attempt];
      if (delay === undefined) return this.update('occupied');
      this.retry = setTimeout(() => {
        this.retry = undefined;
        this.listen(attempt + 1);
      }, delay).unref();
      this.update('waiting');
    });
    server.listen({ host: paletteHost, port: this.port, exclusive: true }, () => {
      // A quick disable can run before Node finishes binding.
      if (this.active !== server) server.close();
      else this.update('listening');
    });
    if (!attempt) this.update('starting');
  }

  private shutdown(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    clearInterval(this.pulse);
    this.pulse = undefined;
    const server = this.active;
    this.active = undefined;
    if (server?.listening) server.close();
    for (const stream of this.streams) stream.end();
    this.streams.clear();
    server?.closeAllConnections();
  }

  stop(): void {
    this.shutdown();
    this.snapshot = empty;
    this.update('off');
  }

  publish(colors: unknown, trackChanged: boolean): void {
    if (this.phase === 'off' || typeof trackChanged !== 'boolean') return;
    const next = paletteJson(colors);
    if (next === undefined || (!trackChanged && next === this.snapshot)) return;
    this.snapshot = next;
    this.send(this.event());
  }

  private event(): string {
    return 'event: palette\ndata: ' + this.snapshot + '\n\n';
  }

  private send(payload: string): void {
    for (const stream of this.streams) {
      if (stream.destroyed || stream.writableLength >= 65536) stream.destroy();
      else stream.write(payload);
    }
  }

  private respond(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const { origin, host } = req.headers;
    const reject = (status: number) => { res.writeHead(status).end(); };
    if (host !== paletteHost + ':' + req.socket.localPort ||
        (origin !== undefined && !allowedOrigin(origin))) return reject(403);
    if (req.url !== palettePath && req.url !== paletteEvents) return reject(404);
    if (origin !== undefined) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS' && req.headers['access-control-request-method'] === 'GET' &&
          req.headers['access-control-request-headers'] === undefined) {
        res.setHeader('Access-Control-Allow-Methods', 'GET');
        if (req.headers['access-control-request-private-network'] === 'true') {
          res.setHeader('Access-Control-Allow-Private-Network', 'true');
        }
        return res.writeHead(204).end();
      }
    }
    if (req.method !== 'GET') return res.writeHead(405, { Allow: 'GET, OPTIONS' }).end();
    if (req.url === palettePath) {
      return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(this.snapshot);
    }
    if (this.streams.size >= streamLimit) return res.writeHead(503, { 'Retry-After': '5' }).end();
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
    this.streams.add(res);
    res.on('close', () => {
      this.streams.delete(res);
      if (!this.streams.size) {
        clearInterval(this.pulse);
        this.pulse = undefined;
      }
    });
    res.write(this.event());
    this.pulse ??= setInterval(() => this.send(': heartbeat\n\n'), 20000).unref();
  }
}
