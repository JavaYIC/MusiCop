const test = require('node:test');
const assert = require('node:assert/strict');
const { LxRequests, lxLimits } = require('../.test-build/main/lx-budget.js');

test('LX releases completed requests while enforcing the job limit', () => {
  const requests = new LxRequests();
  for (let i = 1; i <= 24; ++i) {
    assert.ok(requests.begin(i) instanceof AbortController);
    requests.complete(i);
  }
  assert.equal(requests.begin(25), 'invalid');
  assert.equal(lxLimits.lookupMs, 8000);
  assert.ok(lxLimits.chainMs >= lxLimits.lookupMs);
});

test('LX limits concurrent reads and never reuses IDs after completion or cancellation', () => {
  const requests = new LxRequests();
  for (const id of [0, NaN, -1, 1.5, '1']) assert.equal(requests.begin(id), 'invalid');
  const jobs = Array.from({ length: 8 }, (_, i) => requests.begin(i + 1));
  assert.equal(requests.begin(9), 'busy');
  requests.abort(5);
  assert.ok(jobs[4].signal.aborted);
  assert.equal(requests.begin(5), 'invalid');
  const next = requests.begin(10);
  assert.ok(next instanceof AbortController);
  requests.complete(1);
  assert.equal(requests.begin(1), 'invalid');
  requests.cancelPending();
  assert.ok(!jobs[0].signal.aborted);
  assert.ok(next.signal.aborted && jobs.slice(1).every(c => c.signal.aborted));
  assert.ok(requests.begin(11) instanceof AbortController);
});

test('blocked messages are bounded separately and do not exhaust legitimate reads', () => {
  const requests = new LxRequests();
  for (let i = 1; i <= 40; ++i) assert.equal(requests.begin(i, false), 'denied');
  for (let i = 41; i <= 64; ++i) {
    assert.ok(requests.begin(i, true) instanceof AbortController);
    requests.complete(i);
  }
  assert.equal(requests.begin(65, false), 'invalid');
});
