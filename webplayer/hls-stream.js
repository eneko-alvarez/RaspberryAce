const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

let generation = 0;

// Audio tracks as ffmpeg announces them: "Stream #0:1[0x101](spa): Audio: aac, ..."
function parseAudioTracks(log) {
  const input = log.split(/^(?:Output #0|Stream mapping:)/m)[0];
  return [...input.matchAll(/^\s*Stream #0:\d+(?:\[\w+\])?(?:\((\w+)\))?: Audio: /gm)]
    .map((match, index) => ({ index, language: match[1] || null }));
}

function probeSegment(file) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_name,width,height', '-of', 'json', file
    ], { timeout: 5000 }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout).streams?.[0] || null); } catch (parseError) { reject(parseError); }
    });
  });
}

// Repackages one source as HLS. Calls onReady once a real video segment exists,
// or onFail('dead' | 'busy' | 'unresolved') once if that never happens. onEnd fires when a
// stream that was already playing dies on its own. `source.audio` picks the track.
function startHlsStream(source, rootDir, { onReady, onFail, onEnd = () => {} }) {
  // Every start gets its own folder and URLs, so neither a browser cache nor a
  // process that is still closing can mix old video into a new stream.
  const token = `${Date.now().toString(36)}-${++generation}`;
  const dir = path.join(rootDir, token);
  fs.mkdirSync(dir, { recursive: true });
  const playlist = path.join(dir, 'index.m3u8');
  const startedAt = Date.now();
  let state = 'starting';
  let failure = 'dead';
  let probing = false;
  let log = '';

  const child = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'info', '-nostats', '-nostdin',
    '-fflags', '+genpts+discardcorrupt',
    '-i', source.url,
    '-map', '0:v:0', '-map', `0:a:${source.audio || 0}?`,
    '-c:v', 'copy',
    // Browsers cannot decode the MP2/AC-3 audio many broadcasts carry.
    '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-af', 'aresample=async=1000',
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '12', '-hls_delete_threshold', '4',
    '-hls_flags', 'delete_segments+omit_endlist+temp_file',
    '-hls_segment_filename', path.join(dir, 'seg%06d.ts'),
    playlist
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  child.stderr.on('data', data => {
    if (state !== 'starting' || log.length > 65536) return;
    log += data;
    // The proxy answers 503/403 when it has no free slot: not the link's fault.
    if (/HTTP error (?:503|403)/.test(log)) failure = 'busy';
    // 502: the engine had not found the link's metadata yet. It usually has it next time.
    else if (/HTTP error 502/.test(log)) failure = 'unresolved';
  });

  const poll = setInterval(async () => {
    if (state !== 'starting' || probing || !fs.existsSync(playlist)) return;
    const segment = fs.readdirSync(dir).find(name => name.endsWith('.ts'));
    if (!segment) return;
    probing = true;
    let video = null;
    try { video = await probeSegment(path.join(dir, segment)); } catch { /* handled below */ }
    if (state !== 'starting') return;
    if (!video?.height) return finish('dead');
    state = 'ready';
    clearInterval(poll);
    onReady({ height: video.height, codec: video.codec_name, audio: parseAudioTracks(log), startMs: Date.now() - startedAt });
  }, 150);

  function cleanup() {
    clearInterval(poll);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 1500).unref();
    }
    // ffmpeg may still be closing its last segment.
    const remove = () => fs.rmSync(dir, { recursive: true, force: true });
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) remove();
    else child.once('exit', remove);
  }

  function finish(reason) {
    if (state === 'stopped') return;
    const wasReady = state === 'ready';
    state = 'stopped';
    cleanup();
    if (wasReady) onEnd();
    else onFail(reason);
  }

  child.on('error', () => finish('dead'));
  child.on('exit', () => finish(failure));

  return {
    token,
    dir,
    startedAt,
    stop() {
      if (state === 'stopped') return;
      state = 'stopped';
      cleanup();
    }
  };
}

module.exports = { startHlsStream, parseAudioTracks };
