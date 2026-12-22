const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(`${__dirname}/public/js/app.js`, 'utf8');
function setup() {
  const reloads = [];
  const instance = { recoverMediaError() { this.recoveries = (this.recoveries || 0) + 1; } };
  const channel = { streamId: 'current' };
  const context = vm.createContext({ hls: instance, activeChannel: channel, recoveredHls: new WeakSet(), Hls: { ErrorTypes: { MEDIA_ERROR: 'mediaError' } }, videoEl: { error: { message: 'decode error' } }, console: { warn() {} }, scheduleActiveChannelReload: reason => reloads.push(reason) });
  for (const name of ['handleHlsPlaybackError', 'handleVideoError']) {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\nfunction ', start + 1);
    vm.runInContext(source.slice(start, end), context);
  }
  return { context, instance, channel, reloads };
}
test('native video errors do not preempt HLS recovery', () => {
  const { context, instance, channel, reloads } = setup();
  context.handleVideoError();
  context.handleHlsPlaybackError(instance, channel, { fatal: false, type: 'mediaError' });
  assert.equal(reloads.length, 0);
  context.handleHlsPlaybackError(instance, channel, { fatal: true, type: 'mediaError' });
  assert.equal(instance.recoveries, 1);
  assert.equal(reloads.length, 0);
  context.handleHlsPlaybackError(instance, channel, { fatal: true, type: 'mediaError' });
  assert.equal(reloads.length, 1);
});
test('fatal network failure reloads, stale HLS errors are ignored', () => {
  const { context, instance, channel, reloads } = setup();
  context.handleHlsPlaybackError({}, channel, { fatal: true, type: 'networkError' });
  assert.equal(reloads.length, 0);
  context.handleHlsPlaybackError(instance, channel, { fatal: true, type: 'networkError', details: 'manifestLoadError' });
  assert.deepEqual(reloads, ['manifestLoadError']);
});
test('native HLS still reloads on an actual video error', () => {
  const { context, reloads } = setup();
  context.hls = null;
  context.handleVideoError();
  assert.deepEqual(reloads, ['decode error']);
});
