const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { spawnSync } = require('child_process');
const { probeVideo, classifyEvidence } = require('./video-probe');

function fixture(t, mode, media) {
  let samples = 0;
  let streams = 0;
  let openStreams = 0;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/statplugin')) {
      samples++;
      res.end(JSON.stringify({ status: 'success', engine_available: mode !== 'offline', samples: [{ observed_at: samples, downloaded: samples * 1000, peers: 20, buffer_progress: samples }] }));
      return;
    }
    streams++;
    openStreams++;
    res.on('close', () => openStreams--);
    if (mode === 'missing') { res.writeHead(404); res.end(); }
    else if (mode === 'busy') { res.writeHead(503); res.end(); }
    else if (mode === 'invalid') { res.end('this is not video'); }
    else if (mode === 'video') { res.end(media); }
    else { res.writeHead(200); res.flushHeaders(); }
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, streams: () => streams, openStreams: () => openStreams })));
}

test('only decoded video can be green; peers alone do not imply availability', () => {
  assert.equal(classifyEvidence({ peers: 30, decodedFrames: 0, mediaSeconds: 0 }).tier, 'red');
  assert.equal(classifyEvidence({ decodedFrames: 1, mediaSeconds: .1 }).tier, 'yellow');
  assert.equal(classifyEvidence({ downloadProgress: true }).tier, 'yellow');
  assert.equal(classifyEvidence({ bufferProgress: true }).tier, 'yellow');
  assert.equal(classifyEvidence({ infrastructureError: 'offline', downloadProgress: true }).tier, 'unknown');
  assert.equal(classifyEvidence({ decodedFrames: 30, mediaSeconds: 3, peers: 1 }).tier, 'green');
});

test('real FFmpeg decodes a synthetic TS through the proxy HTTP path', async t => {
  const generated = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '4', '-c:v', 'mpeg2video', '-threads', '1', '-f', 'mpegts', 'pipe:1']);
  assert.equal(generated.status, 0, generated.stderr.toString());
  const service = await fixture(t, 'video', generated.stdout);
  const progress = [];
  const result = await probeVideo('127.0.0.1', service.port, 'a'.repeat(40), { timeoutMs: 5000, onProgress: data => progress.push(data) });
  assert.equal(result.tier, 'green');
  assert.ok(result.decodedFrames >= 3);
  assert.ok(result.mediaSeconds >= 2.5);
  assert.ok(result.bytesReceived > 0);
  assert.ok(progress.some(data => data.decodedFrames > 0));
});

for (const [mode, tier] of [['missing', 'red'], ['busy', 'unknown'], ['invalid', 'red'], ['offline', 'unknown']]) {
  test(`${mode} produces ${tier} and cleans up`, async t => {
    const service = await fixture(t, mode);
    const result = await probeVideo('127.0.0.1', service.port, 'a'.repeat(40), { timeoutMs: 3000 });
    assert.equal(result.tier, tier);
    if (mode === 'offline') assert.equal(service.streams(), 0);
  });
}

test('engine download progress without decoded video is yellow at deadline', async t => {
  const service = await fixture(t, 'hanging');
  const result = await probeVideo('127.0.0.1', service.port, 'a'.repeat(40), { timeoutMs: 2200 });
  assert.equal(result.tier, 'yellow');
  assert.equal(result.decodedFrames, 0);
});

test('cancel promptly closes the HTTP stream and decoder without inventing a failure', async t => {
  const service = await fixture(t, 'hanging');
  const controller = new AbortController();
  const pending = probeVideo('127.0.0.1', service.port, 'a'.repeat(40), { signal: controller.signal });
  await new Promise(resolve => setTimeout(resolve, 150));
  const start = Date.now();
  controller.abort();
  assert.equal(await pending, null);
  assert.ok(Date.now() - start < 2000);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(service.openStreams(), 0);
});
