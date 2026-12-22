const http = require('http');
const { spawn } = require('child_process');

const PROBE_TIMEOUT_MS = 30000;

function streamStatus(host, port, contentId, signal) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path: `/statplugin?action=stream_status&content_id=${contentId}`, signal }, res => {
      let body = '';
      res.on('data', chunk => {
        body += chunk;
        if (body.length > 65536) req.destroy(new Error('Respuesta demasiado grande'));
      });
      res.on('error', reject);
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (res.statusCode !== 200 || data.status !== 'success' || typeof data.engine_available !== 'boolean' || !Array.isArray(data.samples)) throw new Error('Invalid status');
          resolve(data);
        } catch { reject(new Error('No se pudo consultar el motor')); }
      });
    });
    const deadline = setTimeout(() => req.destroy(new Error('Estado del motor agotado')), 3500);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', reject);
  });
}

function classifyEvidence(evidence) {
  if (evidence.decodedFrames >= 3 && evidence.mediaSeconds >= 2.5) return { tier: 'green', reason: 'Vídeo comprobado' };
  if (evidence.infrastructureError) return { tier: 'unknown', reason: 'No se pudo comprobar' };
  if (evidence.decodedFrames > 0 || evidence.downloadProgress || evidence.bufferProgress) return { tier: 'yellow', reason: 'Arranque parcial o lento' };
  return { tier: 'red', reason: 'Sin vídeo en la prueba' };
}

function probeVideo(host, port, contentId, { signal, onProgress = () => {}, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    const local = new AbortController();
    const evidence = { decodedFrames: 0, mediaSeconds: 0, bytesReceived: 0, peers: null, downloadProgress: false, bufferProgress: false, infrastructureError: null };
    let child = null;
    let request = null;
    let response = null;
    let stopped = false;
    let cancelled = false;
    let progressBuffer = '';
    let sampleBaseline = null;
    let lastObservation = null;
    let pollTimer;
    let killTimer;
    let deadline;
    function result() {
      const decision = classifyEvidence(evidence);
      // An interrupted test without evidence must not overwrite an earlier result.
      if (cancelled && !evidence.decodedFrames && !evidence.downloadProgress && !evidence.bufferProgress) return null;
      return { ...decision, ...evidence, checkedAt: Date.now(), cancelled };
    }
    function finish() {
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', cancel);
      resolve(result());
    }
    function stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(deadline);
      clearTimeout(pollTimer);
      local.abort();
      response?.destroy();
      request?.destroy();
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), 1000);
      } else finish();
    }
    function cancel() { cancelled = true; stop(); }
    signal?.addEventListener('abort', cancel, { once: true });
    deadline = setTimeout(stop, timeoutMs);
    function publish() {
      if (!stopped) {
        const decision = classifyEvidence(evidence);
        onProgress({ ...evidence, ...decision, tier: decision.tier === 'red' ? 'unknown' : decision.tier });
      }
    }
    async function poll() {
      try {
        const data = await streamStatus(host, port, contentId, local.signal);
        if (stopped) return;
        if (!data.engine_available) {
          evidence.infrastructureError = 'Motor no disponible';
          stop();
          return;
        }
        evidence.infrastructureError = null;
        for (const sample of data.samples) {
          if (sample.observed_at === lastObservation) continue;
          lastObservation = sample.observed_at;
          const number = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
          const downloaded = number(sample.downloaded) + number(sample.http_downloaded);
          const buffer = sample.buffer_progress == null ? null : number(sample.buffer_progress);
          const peers = number(sample.peers) + number(sample.http_peers);
          evidence.peers = peers;
          if (sampleBaseline) {
            evidence.downloadProgress ||= downloaded > sampleBaseline.downloaded;
            evidence.bufferProgress ||= buffer !== null && sampleBaseline.buffer !== null && buffer > sampleBaseline.buffer;
          }
          sampleBaseline = { downloaded, buffer };
        }
        publish();
      } catch {
        if (!stopped) evidence.infrastructureError = 'No se pudo consultar el motor';
      }
      if (!stopped) pollTimer = setTimeout(poll, 1000);
    }
    async function start() {
      try {
        const ready = await streamStatus(host, port, contentId, local.signal);
        if (stopped) return;
        if (!ready.engine_available) throw new Error('Motor no disponible');
        child = spawn('ffmpeg', [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1',
          '-analyzeduration', '2000000', '-probesize', '2000000', '-i', 'pipe:0',
          '-map', '0:v:0', '-an', '-sn', '-dn', '-threads', '1', '-t', '3',
          '-stats_period', '0.5', '-progress', 'pipe:3', '-f', 'null', '-'
        ], { stdio: ['pipe', 'ignore', 'ignore', 'pipe'] });
        child.on('error', () => { evidence.infrastructureError = 'FFmpeg no disponible'; stop(); });
        child.on('close', () => {
          if (!stopped) stop();
          finish();
        });
        child.stdin.on('error', () => {}); // Normal when the short decode completes.
        child.stdio[3].on('data', chunk => {
          progressBuffer += chunk.toString();
          const lines = progressBuffer.split('\n');
          progressBuffer = lines.pop();
          for (const line of lines) {
            const [key, value] = line.trim().split('=');
            if (key === 'frame') evidence.decodedFrames = Math.max(evidence.decodedFrames, Number(value) || 0);
            if (key === 'out_time_us') evidence.mediaSeconds = Math.max(evidence.mediaSeconds, (Number(value) || 0) / 1000000);
          }
          publish();
        });
        request = http.get({ host, port, path: `/content_id/${contentId}/stream.ts`, signal: local.signal }, res => {
          response = res;
          if (stopped) { res.destroy(); return; }
          if (res.statusCode !== 200) {
            if (![400, 404, 410].includes(res.statusCode)) evidence.infrastructureError = `Proxy HTTP ${res.statusCode}`;
            stop();
            return;
          }
          res.on('data', chunk => { evidence.bytesReceived += chunk.length; });
          res.on('error', () => { if (!stopped) { evidence.infrastructureError = 'Conexión con el proxy interrumpida'; stop(); } });
          res.pipe(child.stdin);
        });
        request.on('error', () => { if (!stopped) { evidence.infrastructureError = 'Proxy no disponible'; stop(); } });
        void poll();
      } catch {
        if (!stopped) { evidence.infrastructureError = 'Motor o proxy no disponible'; stop(); }
      }
    }
    if (signal?.aborted) cancel();
    else void start();
  });
}

module.exports = { probeVideo, streamStatus, classifyEvidence, PROBE_TIMEOUT_MS };
