const test = require('node:test');
const assert = require('node:assert/strict');
const { createPeerChecks } = require('./peer-checks');
const idA = 'a'.repeat(40);
const idB = 'b'.repeat(40);
const tick = () => new Promise(resolve => setImmediate(resolve));
const result = tier => ({ tier, reason: tier, checkedAt: Date.now() });

test('manual only, deduplication, cache and expiry', async () => {
  let now = 1000000;
  const calls = [];
  const checks = createPeerChecks(async id => { calls.push(id); return { ...result('green'), checkedAt: now }; }, () => now);
  assert.equal(checks.snapshot().job, null);
  assert.deepEqual(calls, []);
  const channels = [{ contentId: idA }, { contentId: idA }, { contentId: 'invalid' }];
  checks.start('Noticias', 'CNN', channels);
  await tick();
  assert.deepEqual(calls, [idA]);
  assert.equal(checks.snapshot().job.total, 1);
  checks.start('Noticias', 'CNN', channels);
  await tick();
  assert.equal(calls.length, 1);
  now += 120000;
  checks.start('Noticias', 'CNN', channels);
  await tick();
  assert.equal(calls.length, 2);
});

test('incremental publication, one global job, active cancellation preserves completed results', async () => {
  let signal;
  let report;
  const checks = createPeerChecks(async (id, options) => {
    if (id === idA) return result('green');
    signal = options.signal;
    report = options.onProgress;
    return new Promise(resolve => options.signal.addEventListener('abort', () => resolve(null)));
  });
  checks.start('Noticias', 'CNN', [{ contentId: idA }, { contentId: idB }]);
  await tick();
  assert.equal(checks.snapshot().results[idA].tier, 'green');
  assert.equal(checks.snapshot().job.status, 'running');
  assert.equal(checks.snapshot().job.completed, 1);
  report({ tier: 'yellow', decodedFrames: 1 });
  assert.equal(checks.snapshot().job.currentResult.tier, 'yellow');
  assert.throws(() => checks.start('Otra', 'Otra', [{ contentId: idB }]), { status: 409 });
  checks.cancel();
  assert.equal(signal.aborted, true);
  await tick();
  const state = checks.snapshot();
  assert.equal(state.job.status, 'cancelled');
  assert.equal(state.results[idA].tier, 'green');
  assert.equal(state.results[idB], undefined);
  assert.equal(state.job.completed, 1);
});

test('cancellation retains useful evidence from the interrupted channel', async () => {
  const checks = createPeerChecks((id, { signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve(result('yellow')))));
  checks.start('Noticias', 'CNN', [{ contentId: idA }, { contentId: idB }]);
  checks.cancel();
  await tick();
  assert.equal(checks.snapshot().results[idA].tier, 'yellow');
  assert.equal(checks.snapshot().results[idB], undefined);
});

test('failed probes stay unknown and the job continues', async () => {
  const checks = createPeerChecks(async id => { if (id === idA) throw new Error('offline'); return result('red'); });
  checks.start('Noticias', 'CNN', [{ contentId: idA }, { contentId: idB }]);
  await tick();
  const state = checks.snapshot();
  assert.equal(state.results[idA].tier, 'unknown');
  assert.equal(state.results[idB].tier, 'red');
  assert.equal(state.job.completed, 2);
  assert.equal(state.job.status, 'done');
});

test('range selects thirds of the visible channel list', async () => {
  const { sliceRange } = require('./peer-checks');
  const list = Array.from({ length: 7 }, (_, i) => i);
  assert.deepEqual(sliceRange(list, 'all'), list);
  assert.deepEqual(sliceRange(list, '1'), [0, 1, 2]);
  assert.deepEqual(sliceRange(list, '2'), [3, 4, 5]);
  assert.deepEqual(sliceRange(list, '3'), [6]);
  const calls = [];
  const checks = createPeerChecks(async id => { calls.push(id); return result('red'); });
  checks.start('Noticias', 'CNN', [{ contentId: idA }, { contentId: idB }, { contentId: 'c'.repeat(40) }], { range: '2' });
  await tick();
  assert.deepEqual(calls, [idB]);
  assert.throws(() => createPeerChecks(async () => result('red')).start('N', 'C', [{ contentId: idA }], { range: '9' }), { status: 400 });
  assert.throws(() => createPeerChecks(async () => result('red')).start('N', 'C', [{ contentId: idA }], { range: '3' }), { status: 400 });
});

test('stopOnGreen stops at the first verified channel', async () => {
  const idC = 'c'.repeat(40);
  const calls = [];
  const checks = createPeerChecks(async id => { calls.push(id); return result(id === idB ? 'green' : 'red'); });
  checks.start('Noticias', 'CNN', [{ contentId: idA }, { contentId: idB }, { contentId: idC }], { stopOnGreen: true });
  await tick(); await tick(); await tick();
  const { job } = checks.snapshot();
  assert.deepEqual(calls, [idA, idB]);
  assert.equal(job.status, 'found');
  assert.equal(job.foundId, idB);
  assert.equal(job.completed, 2);
});

test('stopOnGreen uses a fresh cached green without probing again', async () => {
  const calls = [];
  const checks = createPeerChecks(async id => { calls.push(id); return result('green'); });
  checks.start('Noticias', 'CNN', [{ contentId: idA }]);
  await tick();
  checks.start('Noticias', 'CNN', [{ contentId: idA }, { contentId: idB }], { stopOnGreen: true });
  await tick();
  assert.deepEqual(calls, [idA]);
  assert.equal(checks.snapshot().job.foundId, idA);
});
