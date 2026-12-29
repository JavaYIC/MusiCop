const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { PaletteService } = require('../.test-build/main/palette-service.js');
const { paletteAddress, paletteJson, palettePath, paletteEvents } = require('../.test-build/shared/palette.js');

const colors = [{ hex: '#134967', weight: 0.7 }, { hex: '#FFE22D', weight: 0.3 }];
const frame = values => 'event: palette\ndata: ' + JSON.stringify({ version: 1, colors: values }) + '\n\n';

function create(t, port = 0, retries = []) {
  const states = [];
  const service = new PaletteService(state => states.push(state), port, retries);
  t.after(() => service.stop());
  return { service, states };
}

async function listen(service) {
  service.start();
  const server = service.active;
  await once(server, 'listening');
  assert.equal(service.status, 'listening');
  assert.equal(server.address().address, '127.0.0.1');
  return server.address().port;
}

function request(port, path = palettePath, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path, headers, method, agent: false }, resolve).on('error', reject).end();
  });
}

async function subscribe(t, port) {
  const res = await request(port, paletteEvents);
  t.after(() => res.destroy());
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /^text\/event-stream/);
  res.setEncoding('utf8');
  const reader = res[Symbol.asyncIterator]();
  let buffer = '';
  return async () => {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.next();
      if (done) return;
      buffer += value;
    }
    const end = buffer.indexOf('\n\n') + 2;
    const message = buffer.slice(0, end);
    buffer = buffer.slice(end);
    return message;
  };
}

test('palette v1 uses the original local addresses and only exposes validated colors', () => {
  assert.equal(paletteAddress + palettePath, 'http://127.0.0.1:38461/v1/palette');
  assert.equal(paletteAddress + paletteEvents, 'http://127.0.0.1:38461/v1/palette/events');
  assert.equal(paletteJson([]), '{"version":1,"colors":[]}');
  assert.deepEqual(JSON.parse(paletteJson([{ hex: '#abcdef', weight: 1, title: 'private' }])),
    { version: 1, colors: [{ hex: '#ABCDEF', weight: 1 }] });
  for (const input of [undefined, null, {}, [null], Array(3), Array(6).fill(colors[0]), colors.toReversed(),
    [colors[0]], [{ hex: 'yellow', weight: 1 }], [{ hex: '#FFFFFF', weight: '1' }],
    [{ hex: '#000000', weight: NaN }], [{ hex: '#FFFFFF', weight: Infinity }],
    [{ hex: '#00FF00', weight: .5 }, { hex: '#00ff00', weight: .5 }]]) {
    assert.equal(paletteJson(input), undefined);
  }
});

test('snapshot, multiple subscribers, same-cover changes and clearing agree', { timeout: 5000 }, async t => {
  const { service } = create(t);
  service.publish(colors, true);
  const port = await listen(service);
  const first = await subscribe(t, port);
  assert.equal(await first(), frame([]));
  service.publish(colors, false);
  assert.equal(await first(), frame(colors));
  const second = await subscribe(t, port);
  assert.equal(await second(), frame(colors));
  const snapshot = await request(port);
  assert.equal(snapshot.statusCode, 200);
  assert.match(snapshot.headers['content-type'], /^application\/json/);
  assert.equal(snapshot.headers['cache-control'], 'no-store');
  assert.equal(snapshot.headers['x-content-type-options'], 'nosniff');
  let json = '';
  for await (const chunk of snapshot) json += chunk;
  assert.equal(json, JSON.stringify({ version: 1, colors }));
  service.publish(colors, false);
  service.publish([{}], true);
  service.publish(colors, true);
  service.publish([], true);
  for (const read of [first, second]) {
    assert.equal(await read(), frame(colors));
    assert.equal(await read(), frame([]));
  }
  service.publish(colors, true);
  assert.equal(await first(), frame(colors));
  service.stop();
  assert.equal(service.status, 'off');
  assert.equal(await first(), undefined);
  const next = await subscribe(t, await listen(service));
  assert.equal(await next(), frame([]));
});

test('only expected origins, methods and paths can access the local palette', async t => {
  const port = await listen(create(t).service);
  async function check(status, headers, method, path) {
    const r = await request(port, path, headers, method);
    r.resume();
    assert.equal(r.statusCode, status);
    return r.headers;
  }
  await check(403, { Host: 'other.invalid' });
  await check(403, { Origin: 'https://example.org' });
  await check(403, { Origin: 'null' });
  await check(403, { Origin: 'http://localhost.example.org' });
  await check(404, {}, 'GET', '/');
  await check(404, {}, 'GET', palettePath + '?x');
  await check(405, {}, 'POST');
  await check(405, {}, 'OPTIONS');
  const local = { Origin: 'http://127.0.0.1:12345', 'Access-Control-Request-Method': 'GET' };
  const preflight = await check(204, { ...local, 'Access-Control-Request-Private-Network': 'true' }, 'OPTIONS');
  assert.equal(preflight['access-control-allow-private-network'], 'true');
  assert.equal(preflight['access-control-allow-methods'], 'GET');
  await check(405, { ...local, 'Access-Control-Request-Headers': 'custom' }, 'OPTIONS');
  for (const origin of ['https://localhost:1234', 'http://[::1]:2345', 'chrome-extension://' + 'a'.repeat(32),
    'moz-extension://12345678-1234-1234-1234-123456789abc']) {
    const headers = await check(200, { Origin: origin });
    assert.equal(headers['access-control-allow-origin'], origin);
    assert.equal(headers.vary, 'Origin');
  }
});

test('a busy port never displaces its owner and queued colors survive handover', { timeout: 5000 }, async t => {
  const owner = create(t).service;
  const port = await listen(owner);
  const { service, states } = create(t, port, [80, 150, 250]);
  service.start();
  await once(service.active, 'error');
  assert.equal(service.status, 'waiting');
  service.publish(colors, true);
  const original = await subscribe(t, port);
  assert.equal(await original(), frame([]));
  owner.stop();
  for (let i = 0; i < 80 && service.status === 'waiting'; i++) await wait(10);
  assert.deepEqual(states, ['starting', 'waiting', 'listening']);
  const read = await subscribe(t, port);
  assert.equal(await read(), frame(colors));
});

test('retry, cancel during bind and disable while waiting do not leave a listener', async t => {
  const owner = create(t).service;
  const port = await listen(owner);
  const manual = create(t, port).service;
  manual.start();
  await once(manual.active, 'error');
  assert.equal(manual.status, 'occupied');
  const cancel = create(t, port, [40]).service;
  cancel.start();
  await once(cancel.active, 'error');
  cancel.stop();
  owner.stop();
  const rapid = create(t, port).service;
  rapid.start();
  rapid.stop();
  await wait(90);
  assert.equal(rapid.status, 'off');
  assert.equal(cancel.status, 'off');
  assert.equal(await listen(manual), port);
});

test('a full stream pool still serves snapshots and releases disconnected clients', { timeout: 5000 }, async t => {
  const { service } = create(t);
  const port = await listen(service);
  const streams = await Promise.all(Array.from({ length: 32 }, () => request(port, paletteEvents)));
  assert.ok(streams.every(r => r.statusCode === 200));
  const busy = await request(port, paletteEvents);
  busy.resume();
  assert.equal(busy.statusCode, 503);
  assert.equal(busy.headers['retry-after'], '5');
  const snapshot = await request(port);
  snapshot.resume();
  assert.equal(snapshot.statusCode, 200);
  for (const stream of streams) stream.destroy();
  for (let i = 0; i < 40 && service.streams.size; i++) await wait(10);
  assert.equal(service.streams.size, 0);
  assert.equal(service.pulse, undefined);
});
