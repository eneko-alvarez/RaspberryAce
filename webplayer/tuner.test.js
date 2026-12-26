const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setTimeout: sleep } = require('node:timers/promises');
const { createTuner } = require('./tuner');
const { createSourceHealth } = require('./source-health');
const { createSignalScan } = require('./signal-scan');

const timing = { patience: 120, max: 240, grace: 40, tick: 10, busyRetry: 20, reopenPause: 10 };

// behaviour: { sourceId: [msUntilReady, height, codec] | 'silent' | 'dead' | ['busy', then] }
function setup(t, behaviour, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-tuner-'));
  const health = createSourceHealth(path.join(dir, 'health.json'));
  const log = { started: [], open: new Set(), peak: 0, handlers: {} };
  let token = 0;
  let scan;
  const tuner = createTuner({
    health, timing: { ...timing, ...options.timing }, slots: options.slots,
    onActivity: () => scan?.yieldSlots(),
    startStream(source, handlers) {
      const name = `s${++token}`;
      log.started.push(source.id);
      log.open.add(name);
      log.peak = Math.max(log.peak, log.open.size);
      log.handlers[source.id] = handlers;
      let plan = behaviour[source.id];
      const [once, then] = Array.isArray(plan) ? plan : [];
      if (['busy', 'unresolved', 'silent'].includes(once)) { behaviour[source.id] = then; plan = once; }
      const timer = plan === 'silent' ? null : setTimeout(() => {
        if (['dead', 'busy', 'unresolved'].includes(plan)) { log.open.delete(name); handlers.onFail(plan); }
        else handlers.onReady({ height: plan[1] || 1080, codec: plan[2] || 'h264', startMs: plan[0] });
      }, Array.isArray(plan) ? plan[0] : 5);
      return { token: name, dir: `/hls/${name}`, startedAt: Date.now(), stop() { clearTimeout(timer); log.open.delete(name); } };
    }
  });
  scan = createSignalScan({ tuner, health, tick: 10 });
  t.after(() => { scan.stop(); tuner.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { tuner, health, log, scan };
}
const channel = (id, ...sources) => ({ id, sources: sources.map(source => (typeof source === 'string' ? { id: source, height: 1080 } : source)) });
async function finished(tuner, id) {
  for (let i = 0; i < 300; i++) {
    const status = tuner.status(id);
    if (status.status !== 'searching') return status;
    await sleep(10);
  }
  throw new Error('search never finished');
}

test('finds the only working link among many and closes the rest', async t => {
  const { tuner, log, health } = setup(t, { a: 'dead', b: 'silent', c: 'silent', d: 'dead', e: 'silent', f: [20], g: 'silent' });
  const result = await finished(tuner, tuner.tune({ channel: channel('uno', 'a', 'b', 'c', 'd', 'e', 'f', 'g'), clientId: 'tv' }).id);
  assert.equal(result.status, 'ready');
  assert.equal(result.sourceId, 'f');
  assert.match(result.url, /^\/live\/s\d+\/index\.m3u8\?client=tv$/);
  assert.equal(log.open.size, 1);
  assert.ok(log.peak <= 4);
  assert.equal(health.state('a'), 'down');
  // A link that was only interrupted is not marked as broken.
  assert.equal(health.state('g'), 'unknown');
});

test('the next zap starts with the link that worked', async t => {
  const { tuner, log } = setup(t, { a: 'dead', b: 'dead', c: 'dead', d: 'dead', e: [10] });
  const uno = channel('uno', 'a', 'b', 'c', 'd', 'e');
  await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  tuner.release('tv');
  assert.equal(log.open.size, 0);
  log.started.length = 0;
  await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  assert.equal(log.started[0], 'e');
});

test('reports failure when no link has video', async t => {
  const { tuner, health, log } = setup(t, { a: 'dead', b: 'silent' });
  const uno = channel('uno', 'a', 'b');
  const result = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.sources.map(source => source.state), ['failed', 'failed']);
  assert.equal(health.signal(uno), 'down');
  assert.equal(log.open.size, 0);
});

test('waits briefly for a better picture', async t => {
  const { tuner } = setup(t, { sd: [10, 480], hd: [30, 1080] });
  const result = await finished(tuner, tuner.tune({ channel: channel('uno', { id: 'sd', height: null }, 'hd'), clientId: 'tv' }).id);
  assert.equal(result.sourceId, 'hd');
});

test('skips video the browser cannot decode, unless it can', async t => {
  const { tuner } = setup(t, { uhd: [5, 2160, 'hevc'], hd: [60] });
  const uno = channel('uno', 'uhd', 'hd');
  const plain = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  assert.equal(plain.sourceId, 'hd');
  assert.equal(plain.sources.find(source => source.id === 'uhd').state, 'incompatible');
  tuner.release('tv');
  const capable = await finished(tuner, tuner.tune({ channel: channel('dos', 'uhd'), clientId: 'tv', hevc: true }).id);
  assert.equal(capable.sourceId, 'uhd');
});

test('a full proxy is retried and not blamed on the link', async t => {
  const { tuner, health } = setup(t, { a: ['busy', [10]] });
  const result = await finished(tuner, tuner.tune({ channel: channel('uno', 'a'), clientId: 'tv' }).id);
  assert.equal(result.status, 'ready');
  assert.equal(health.state('a'), 'ok');
});

test('a link whose metadata was not ready gets a second chance, only one', async t => {
  const { tuner, health, log } = setup(t, { a: ['unresolved', [10]], b: ['unresolved', 'unresolved'] });
  const result = await finished(tuner, tuner.tune({ channel: channel('uno', 'a'), clientId: 'tv' }).id);
  assert.equal(result.status, 'ready');
  assert.equal(health.state('a'), 'ok');
  assert.equal((await finished(tuner, tuner.tune({ channel: channel('dos', 'b'), clientId: 'tv' }).id)).status, 'failed');
  assert.deepEqual(log.started, ['a', 'a', 'b', 'b']);
});

test('a stuck link is reopened if it usually works, and only then', async t => {
  const { tuner, health, log } = setup(t, { a: ['silent', ['silent', [10]]], b: ['silent', [10]] });
  health.ok({ id: 'x', provider: 'LIVE' });
  health.fail({ id: 'y', provider: 'DEAD' });
  const live = channel('uno', { id: 'a', provider: 'LIVE', height: 1080 });
  assert.equal((await finished(tuner, tuner.tune({ channel: live, clientId: 'tv' }).id)).sourceId, 'a');
  assert.equal(health.state('a'), 'ok');
  const dead = channel('dos', { id: 'b', provider: 'DEAD', height: 1080 });
  assert.equal((await finished(tuner, tuner.tune({ channel: dead, clientId: 'tv' }).id)).status, 'failed');
  assert.deepEqual(log.started, ['a', 'a', 'a', 'b']);
});

test('switching keeps the current picture until another link is ready', async t => {
  const { tuner, log } = setup(t, { a: [5], b: [60] });
  const uno = channel('uno', 'a', 'b');
  const first = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  assert.equal(first.sourceId, 'a');
  const change = tuner.tune({ channel: uno, clientId: 'tv', reason: 'switch', from: 'a' });
  await sleep(20);
  assert.equal(tuner.touch(first.url.split('/')[2], 'tv'), `/hls/${first.url.split('/')[2]}`);
  assert.equal((await finished(tuner, change.id)).sourceId, 'b');
  assert.equal(tuner.touch(first.url.split('/')[2], 'tv'), null);
  assert.equal(log.open.size, 1);
});

test('switching with nothing better stays on the same link', async t => {
  const { tuner, log } = setup(t, { a: [5], b: 'dead' });
  const uno = channel('uno', 'a', 'b');
  const first = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  const result = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv', reason: 'switch', from: 'a' }).id);
  assert.equal(result.status, 'ready');
  assert.equal(result.url, first.url);
  assert.equal(log.open.size, 1);
});

test('a rejected link starts at once but lets the others win', async t => {
  const { tuner, health, log } = setup(t, { a: [5], b: [40], c: 'silent', d: 'silent', e: 'silent' }, { timing: { rejectedGrace: 80 } });
  health.ok({ id: 'a' }, { height: 1080, codec: 'h264' });
  health.demote('a');
  const both = await finished(tuner, tuner.tune({ channel: channel('uno', 'b', 'a'), clientId: 'tv' }).id);
  assert.equal(both.sourceId, 'b');
  tuner.release('tv');
  log.started.length = 0;
  const only = await finished(tuner, tuner.tune({ channel: channel('dos', 'c', 'd', 'e', 'a'), clientId: 'tv' }).id);
  assert.equal(only.sourceId, 'a');
  assert.equal(log.started[0], 'a');
});

test('switching gives up after a while and keeps the picture', async t => {
  const { tuner, log } = setup(t, { a: [5], b: 'silent', c: 'silent', d: 'silent', e: 'silent', f: 'silent', g: 'silent' }, { timing: { switchLimit: 60 } });
  const uno = channel('uno', { id: 'a', height: 2000 }, 'b', 'c', 'd', 'e', 'f', 'g');
  const first = await finished(tuner, tuner.tune({ channel: channel('uno', 'a'), clientId: 'tv' }).id);
  const startedAt = Date.now();
  const result = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv', reason: 'switch', from: 'a' }).id);
  assert.ok(Date.now() - startedAt < 115, 'it took longer than one round');
  assert.equal(result.url, first.url);
  assert.equal(log.open.size, 1);
});

test('after a cut, the link that was playing goes before those known to be dead', async t => {
  const { tuner, health, log } = setup(t, { a: [5], b: 'dead', c: 'dead', d: 'dead', e: 'dead', f: 'dead' });
  const uno = channel('uno', 'a', 'b', 'c', 'd', 'e', 'f');
  await finished(tuner, tuner.tune({ channel: channel('uno', 'a'), clientId: 'tv' }).id);
  for (const id of ['b', 'c', 'd', 'e', 'f']) health.fail({ id });
  log.started.length = 0;
  const result = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv', reason: 'lost', from: 'a' }).id);
  assert.equal(result.sourceId, 'a');
  assert.equal(log.started[0], 'a');
});

test('a frozen link stays open while another is found, and is only blamed if replaced', async t => {
  const { tuner, health, log } = setup(t, { a: [5], b: [60] });
  const uno = channel('uno', 'a', 'b');
  const first = await finished(tuner, tuner.tune({ channel: channel('uno', 'a'), clientId: 'tv' }).id);
  const token = first.url.split('/')[2];
  const search = tuner.tune({ channel: uno, clientId: 'tv', reason: 'stalled', from: 'a' });
  await sleep(20);
  assert.ok(tuner.touch(token, 'tv'));
  // The picture came back: the search stops and nothing changes.
  tuner.cancel(search.id);
  assert.deepEqual([...log.open], [token]);
  assert.equal(health.state('a'), 'ok');
  const result = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv', reason: 'stalled', from: 'a' }).id);
  assert.equal(result.sourceId, 'b');
  assert.equal(tuner.touch(token, 'tv'), null);
  assert.equal(health.state('a'), 'down');
});

test('two viewers of a frozen link both move to the reopened one', async t => {
  const { tuner, log } = setup(t, { a: [5] });
  const uno = channel('uno', 'a');
  const first = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  tuner.tune({ channel: uno, clientId: 'movil' });
  const tv = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv', reason: 'lost', from: 'a' }).id);
  assert.equal(tv.status, 'ready');
  assert.notEqual(tv.url, first.url);
  const movil = await finished(tuner, tuner.tune({ channel: uno, clientId: 'movil', reason: 'lost', from: 'a' }).id);
  assert.equal(movil.url.split('?')[0], tv.url.split('?')[0]);
  assert.equal(log.open.size, 1);
});

test('a stream that ended is reopened along with the others', async t => {
  const { tuner, log } = setup(t, { a: [5], b: 'dead' });
  const uno = channel('uno', 'a', 'b');
  await finished(tuner, tuner.tune({ channel: channel('uno', 'a'), clientId: 'tv' }).id);
  log.open.clear();
  log.handlers.a.onEnd();
  const result = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv', reason: 'stalled', from: 'a' }).id);
  assert.equal(result.sourceId, 'a');
});

test('another audio track replaces the stream without interrupting or blaming the link', async t => {
  const { tuner, health, log } = setup(t, { a: [5] });
  const uno = channel('uno', 'a');
  const first = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  assert.equal(first.audio, 0);
  const change = tuner.tune({ channel: uno, clientId: 'tv', reason: 'audio', from: 'a', sourceId: 'a', audio: 1 });
  assert.equal(log.open.size, 1);
  const second = await finished(tuner, change.id);
  assert.equal(second.audio, 1);
  assert.notEqual(second.url, first.url);
  assert.equal(log.open.size, 1);
  // Someone else who opens the channel gets the main track, not this one.
  assert.equal((await finished(tuner, tuner.tune({ channel: uno, clientId: 'movil' }).id)).audio, 0);
  assert.equal(health.state('a'), 'ok');
});

test('a lost picture moves to another link, and back if it is the only one', async t => {
  const { tuner } = setup(t, { a: [5], b: 'dead' });
  const uno = channel('uno', 'a', 'b');
  await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  const result = await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv', reason: 'stalled', from: 'a' }).id);
  assert.equal(result.sourceId, 'a');
});

test('two viewers share a stream; it closes when the last one leaves', async t => {
  const { tuner, log } = setup(t, { a: [5] });
  const uno = channel('uno', 'a');
  await finished(tuner, tuner.tune({ channel: uno, clientId: 'tv' }).id);
  assert.equal(tuner.tune({ channel: uno, clientId: 'movil' }).status, 'ready');
  assert.equal(log.started.length, 1);
  tuner.release('tv');
  assert.equal(log.open.size, 1);
  tuner.release('movil');
  assert.equal(log.open.size, 0);
});

test('fast zapping leaves only the last channel open', async t => {
  const { tuner, log } = setup(t, { a: [30], b: [30], c: [30] });
  tuner.tune({ channel: channel('uno', 'a'), clientId: 'tv' });
  await sleep(10);
  tuner.tune({ channel: channel('dos', 'b'), clientId: 'tv' });
  await sleep(10);
  const last = await finished(tuner, tuner.tune({ channel: channel('tres', 'c'), clientId: 'tv' }).id);
  assert.equal(last.channelId, 'tres');
  assert.equal(log.open.size, 1);
});

test('never opens more streams than the proxy allows', async t => {
  const { tuner, log } = setup(t, { a: [5], b: [5], c: 'silent', d: 'silent', e: 'silent', f: [5] }, { slots: 3 });
  await finished(tuner, tuner.tune({ channel: channel('uno', 'a'), clientId: 'uno' }).id);
  await finished(tuner, tuner.tune({ channel: channel('dos', 'b'), clientId: 'dos' }).id);
  const last = await finished(tuner, tuner.tune({ channel: channel('tres', 'c', 'd', 'f'), clientId: 'tres' }).id);
  assert.equal(last.sourceId, 'f');
  assert.ok(log.peak <= 3, `peak ${log.peak}`);
});

test('scan finds signal, gives way to a zap and then resumes', async t => {
  const { tuner, health, log, scan } = setup(t, { a: 'dead', b: [30], c: [5], z: [20] });
  const uno = channel('uno', 'a', 'b');
  const dos = channel('dos', 'c');
  scan.start('Deportes', [uno, dos]);
  await sleep(15);
  assert.equal(scan.snapshot().checking, 'uno');
  await finished(tuner, tuner.tune({ channel: channel('zap', 'z'), clientId: 'tv' }).id);
  for (let i = 0; i < 100 && scan.snapshot().job.status === 'running'; i++) await sleep(10);
  assert.deepEqual({ ...scan.snapshot().job, id: 0 }, { id: 0, label: 'Deportes', total: 2, done: 2, found: 2, status: 'done' });
  assert.equal(health.signal(uno), 'ok');
  // Only the channel being watched is still open.
  assert.equal(log.open.size, 1);
});

test('automatic checks wait while something is playing', async t => {
  const { tuner, log, scan } = setup(t, { a: [5], b: [5] });
  await finished(tuner, tuner.tune({ channel: channel('uno', 'a'), clientId: 'tv' }).id);
  scan.checkOnOpening([channel('dos', 'b')]);
  await sleep(60);
  assert.deepEqual(log.started, ['a']);
  tuner.release('tv');
  await sleep(60);
  assert.deepEqual(log.started, ['a', 'b']);
  assert.equal(log.open.size, 0);
  // Opening the page again soon does not repeat it.
  scan.checkOnOpening([channel('dos', 'b')]);
  await sleep(60);
  assert.deepEqual(log.started, ['a', 'b']);
});

test('source history survives a restart and a damaged file', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-health-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'health.json');
  const health = createSourceHealth(file);
  health.ok({ id: 'b' }, { height: 1080, codec: 'h264' });
  health.fail({ id: 'a' });
  health.save();
  const again = createSourceHealth(file);
  assert.deepEqual(again.rank([{ id: 'a' }, { id: 'c' }, { id: 'b' }]).map(source => source.id), ['b', 'c', 'a']);
  fs.writeFileSync(file, '{broken');
  assert.equal(createSourceHealth(file).state('b'), 'unknown');
});

test('links from a list that usually works are tried first', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-health-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const health = createSourceHealth(path.join(dir, 'health.json'));
  for (let i = 0; i < 6; i++) {
    health.fail({ id: `dead${i}`, provider: 'DEAD' });
    health.ok({ id: `live${i}`, provider: 'LIVE' });
  }
  const order = health.rank([{ id: 'x', provider: 'DEAD', height: 1080 }, { id: 'y', provider: null }, { id: 'z', provider: 'LIVE' }]);
  assert.deepEqual(order.map(source => source.id), ['z', 'y', 'x']);
});

test('one failure does not sink a link that nearly always works, a lasting change does', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-health-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let time = Date.UTC(2026, 0, 1);
  const health = createSourceHealth(path.join(dir, 'health.json'), () => time);
  const later = minutes => { time += minutes * 60000; };
  const good = { id: 'good', provider: 'X' };
  const bad = { id: 'bad', provider: 'X' };
  const fresh = { id: 'fresh', provider: 'X' };
  const order = () => health.rank([bad, fresh, good]).map(source => source.id);
  for (let i = 0; i < 12; i++) { health.ok(good); health.fail(bad); later(60); }
  health.fail(good);
  assert.deepEqual(order(), ['good', 'fresh', 'bad']);
  assert.equal(health.isHopeless(good, 3600000), false);
  assert.equal(health.isHopeless(bad, 24 * 3600000), true);
  // Months later they swap: a few results are enough to notice.
  for (let i = 0; i < 8; i++) { health.fail(good); health.ok(bad); later(60); }
  assert.deepEqual(order(), ['bad', 'fresh', 'good']);
});

test('history saved before the tally existed is still used', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-health-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'health.json');
  const at = Date.now() - 60000;
  fs.writeFileSync(file, JSON.stringify({ providers: {}, links: { a: { failAt: at, failsInARow: 4 }, b: { okAt: at, failsInARow: 0 } } }));
  assert.deepEqual(createSourceHealth(file).rank([{ id: 'a' }, { id: 'c' }, { id: 'b' }]).map(source => source.id), ['b', 'c', 'a']);
});
