const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SourceCircuit } = require('../.test-build/shared/source-circuit.js');

test('403 and 429 suppress a single line immediately, including a late 429 and overlapping success', () => {
  let now = 0;
  const circuit = new SourceCircuit(() => now);
  const ctl = new AbortController();
  const begin = (key = 'gd', signal = ctl.signal) => circuit.begin(key, signal);
  const old = begin();
  begin()(403);
  old();
  assert.equal(begin(), undefined);
  const late = begin('fish');
  ctl.abort();
  late(429);
  const signal = new AbortController().signal;
  now = 299999;
  assert.equal(begin('gd', signal), undefined);
  assert.equal(begin('fish', signal), undefined);
  begin('kuwo', signal)();
  now++;
  begin('gd', signal)();
  begin('fish', signal)();
});

test('two service faults open the circuit, then one real probe can recover or back off', () => {
  let now = 0;
  const circuit = new SourceCircuit(() => now);
  const begin = (signal = new AbortController().signal) => circuit.begin('direct', signal);
  begin()(503);
  now += 61000;
  begin()(503);
  begin()(); // an empty but valid catalog response
  begin()(0);
  begin()(503);
  assert.equal(begin(), undefined);
  for (const ms of [30000, 60000, 120000, 240000, 300000, 300000]) {
    now += ms - 1;
    assert.equal(begin(), undefined);
    now++;
    const probe = begin();
    assert.equal(begin(), undefined);
    probe(503);
  }
  now += 300000;
  const ctl = new AbortController();
  const cancelled = begin(ctl.signal);
  ctl.abort();
  const active = begin();
  cancelled(503);
  assert.equal(begin(), undefined);
  active();
  begin()();
});

test('an ordinary cancelled request is never counted as a service failure', () => {
  const circuit = new SourceCircuit();
  for (let i = 0; i < 4; ++i) {
    const controller = new AbortController();
    const end = circuit.begin('fish', controller.signal);
    controller.abort();
    end(0);
  }
  assert.ok(circuit.begin('fish', new AbortController().signal));
});
