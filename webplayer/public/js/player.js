// The player only knows about channels. Which link is used is decided by the
// server (/api/tune); here we play it, watch it, and ask for another if it dies.
const CONTROLS_HIDE_MS = 2500;
const OSD_MS = 3500;
// Frozen for this long: look for another link while waiting for this one.
const STALL_MS = 5000;
// Frozen for this long and nothing else found: close the link and open it again.
const LOST_MS = 15000;
const START_TIMEOUT_MS = 9000;

const video = $('video');
const screenEl = $('screen');
const tvEl = $('tv');

const player = {
  channel: null,
  sourceId: null,
  url: null,
  height: null,
  hls: null,
  search: 0, // identifies the latest request; older answers are ignored
  switching: false,
  failed: false,
  recoveries: [],
  recovering: null, // { time, since, waiting, told } while the picture is frozen
  fatal: false, // hls.js gave up on the current stream
  audioTracks: [],
  audio: 0,
  language: null, // audio language chosen for this channel
  tuneId: null,
  lastTime: 0,
  lastProgressAt: 0,
  startedAt: 0,
  started: false
};

// One id per tab, so two tabs are two viewers.
const clientId = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
const supportsHevc = Boolean(window.MediaSource?.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"'));

/* ── Tuning ── */

function playChannel(channel) {
  player.channel = channel;
  player.sourceId = null;
  player.recoveries = [];
  player.switching = false;
  player.language = null;
  detachStream();
  showTuning(channel);
  onPlayerChange();
  requestStream({ reason: 'zap' });
}

function closePlayer() {
  if (!player.channel) return;
  player.search++;
  player.channel = null;
  player.sourceId = null;
  player.switching = false;
  detachStream();
  if (document.fullscreenElement) document.exitFullscreen();
  navigator.sendBeacon('/api/release', clientId);
  onPlayerChange();
}

async function requestStream({ reason, sourceId = null, audio = 0 }) {
  const search = ++player.search;
  const channel = player.channel;
  const isCurrent = () => search === player.search;
  const keepsPicture = ['switch', 'audio'].includes(reason);
  const isRecovery = ['stalled', 'lost'].includes(reason);
  try {
    let result = await api('/api/tune', {
      channelId: channel.id, clientId, reason, from: player.sourceId, sourceId, audio, hevc: supportsHevc
    });
    while (result.status === 'searching') {
      if (!isCurrent()) return;
      player.tuneId = result.id;
      if (!keepsPicture) updateTuning(result.sources);
      await new Promise(resolve => setTimeout(resolve, 350));
      if (!isCurrent()) return;
      result = await api(`/api/tune/${result.id}`);
    }
    if (!isCurrent()) return;
    if (keepsPicture) finishSwitch(result, reason, sourceId);
    else if (isRecovery) finishRecovery(result, reason);
    else if (result.status === 'ready') attachStream(result);
    else showNoSignal(channel, result.sources.length);
  } catch (error) {
    if (!isCurrent()) return;
    player.switching = false;
    // The network of this device failed, not the channel.
    if (!error.status && player.recovering && Date.now() - player.recovering.since < 40000) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      if (isCurrent()) requestStream({ reason });
      return;
    }
    // The search expired on the server (for example, after the device slept).
    if (error.status === 404 && !keepsPicture && registerRecovery()) requestStream({ reason: 'zap' });
    else if (keepsPicture && player.started) toast(error.message);
    else showNoSignal(channel, 0, error.message);
  } finally {
    if (isCurrent()) onPlayerChange();
  }
}

function switchSource(sourceId = null) {
  if (!player.channel) return;
  if (!player.started || player.recovering) {
    // Nothing on screen to preserve: search again from scratch.
    detachStream();
    showTuning(player.channel);
    requestStream({ reason: 'zap', sourceId });
    return;
  }
  if (!sourceId && player.channel.sources < 2) { toast('Este canal solo tiene una fuente'); return; }
  player.switching = true;
  toast(sourceId ? 'Probando esa fuente…' : 'Buscando otra fuente…', true);
  onPlayerChange();
  requestStream({ reason: 'switch', sourceId });
}

// Another audio track of the same link.
function selectAudio(audio) {
  if (!player.started || player.switching || player.recovering || audio === player.audio) return;
  player.language = player.audioTracks[audio].language;
  player.switching = true;
  toast('Cambiando el audio…', true);
  onPlayerChange();
  requestStream({ reason: 'audio', sourceId: player.sourceId, audio });
}

function finishSwitch(result, reason, sourceId) {
  player.switching = false;
  if (result.status !== 'ready') { showNoSignal(player.channel, result.sources.length); return; }
  if (result.url === player.url) {
    toast(reason === 'audio' ? 'No se ha podido cambiar el audio' : sourceId ? 'Esa fuente no emite; sigues en la de antes' : 'Ninguna otra fuente emite ahora');
    return;
  }
  attachStream(result);
  toast(reason === 'audio' ? `Audio: ${audioLabels()[result.audio]}` : `Fuente cambiada, ${qualityLabel(result.height)}`);
}

// At most a few automatic attempts per minute, so a dead channel ends in a message.
function registerRecovery() {
  const now = Date.now();
  player.recoveries = player.recoveries.filter(at => now - at < 90000);
  player.recoveries.push(now);
  return player.recoveries.length <= 4;
}

// The picture has frozen. Many cuts mend themselves in seconds, so the link stays
// open with its last frame on screen while the server looks for another: whichever
// comes first wins.
function recover(cause) {
  if (!player.channel || player.failed || !player.url || player.recovering) return;
  console.warn('Stream lost:', cause);
  const { channel } = player;
  if (!registerRecovery()) { showNoSignal(channel, channel.sources); return; }
  player.recovering = { time: video.currentTime, since: Date.now(), waiting: false, told: false };
  player.switching = false;
  if (!player.started) showTuning(channel, 'Esa fuente no arranca. Buscando otra…');
  onPlayerChange();
  requestStream({ reason: 'stalled' });
}

function finishRecovery(result, reason) {
  if (result.status === 'ready' && (result.url !== player.url || player.fatal)) {
    const changed = result.sourceId !== player.sourceId;
    attachStream(result);
    toast(changed ? `Fuente cambiada, ${qualityLabel(result.height)}` : 'Ha vuelto la señal');
  } else if (reason === 'stalled') {
    player.recovering.waiting = true; // nothing else has signal: see watchPicture()
  } else {
    showNoSignal(player.channel, result.sources.length);
  }
}

// Runs every second: notices frozen pictures and those that come back.
function watchPicture() {
  const now = Date.now();
  if (video.currentTime !== player.lastTime) {
    player.lastTime = video.currentTime;
    player.lastProgressAt = now;
  }
  const frozen = now - player.lastProgressAt;
  const { recovering } = player;
  if (!recovering) {
    // While switching, the new link is already on its way.
    if (frozen > (player.started ? STALL_MS : START_TIMEOUT_MS) && !player.switching) recover('stalled');
  } else if (!player.fatal && video.currentTime > recovering.time + 1) {
    player.search++;
    if (player.tuneId) api(`/api/tune/${player.tuneId}/cancel`, {}).catch(() => {});
    player.recovering = null;
    player.recoveries.pop();
    if (recovering.told) toast('Ha vuelto la señal');
    onPlayerChange();
  } else {
    if (player.started && !recovering.told && frozen > 1500) {
      recovering.told = true;
      toast('Se ha cortado. Esperando señal o buscando otra fuente…', true);
    }
    if (recovering.waiting && frozen > LOST_MS) {
      recovering.waiting = false;
      requestStream({ reason: 'lost' });
    }
  }
}

/* ── Playback ── */

function attachStream({ url, sourceId, height, audioTracks = [], audio = 0 }) {
  detachStream();
  Object.assign(player, { url, sourceId, height, audioTracks, audio, started: false, startedAt: Date.now(), lastProgressAt: Date.now(), lastTime: 0 });
  if (window.Hls?.isSupported()) {
    const hls = new Hls({
      // Ten seconds behind the broadcast: enough to ride out P2P hiccups.
      liveSyncDurationCount: 4,
      liveMaxLatencyDurationCount: 12,
      maxLiveSyncPlaybackRate: 1,
      manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 10000, timeoutRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 500 }, errorRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 500 } } }
    });
    player.hls = hls;
    let decoderRecovered = false;
    hls.on(Hls.Events.MANIFEST_PARSED, startPlayback);
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (player.hls !== hls || !data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !decoderRecovered) {
        decoderRecovered = true;
        hls.recoverMediaError();
        return;
      }
      player.fatal = true;
      recover(data.details);
    });
    hls.loadSource(url);
    hls.attachMedia(video);
  } else {
    video.src = url; // Safari on iPhone plays HLS by itself
    startPlayback();
  }
}

function detachStream() {
  player.hls?.destroy();
  Object.assign(player, { hls: null, url: null, height: null, started: false, failed: false, fatal: false, recovering: null, audioTracks: [], audio: 0 });
  $('no-signal').hidden = true;
  screenEl.classList.remove('started');
  video.removeAttribute('src');
  video.load();
}

function startPlayback() {
  video.play().catch(error => {
    if (error.name !== 'NotAllowedError' || !player.url) return;
    // Browsers block sound until the first interaction with the page.
    video.muted = true;
    video.play().catch(() => {});
    toast('Sin sonido: pulsa el altavoz para activarlo');
  });
}

video.addEventListener('playing', () => {
  if (!player.channel || player.started) return;
  player.started = true;
  screenEl.classList.add('started');
  $('tuning').hidden = true;
  showOsd(player.channel.number, player.channel.name);
  showControls();
  onPlayerChange();
  // Keep the chosen language when the link changes.
  const preferred = player.audioTracks.findIndex(track => track.language && track.language === player.language);
  if (preferred >= 0) selectAudio(preferred);
});
video.addEventListener('ended', () => recover('ended'));
video.addEventListener('error', () => {
  if (player.hls || !player.url) return;
  player.fatal = true;
  recover(video.error?.message);
});
video.addEventListener('pause', () => { if (player.url && !video.ended) startPlayback(); });

setInterval(() => {
  if (!player.url || player.failed) return;
  watchPicture();
  updateLive();
}, 1000);

function liveEdge() {
  if (player.hls?.liveSyncPosition) return player.hls.liveSyncPosition;
  const { seekable } = video;
  return seekable.length ? Math.max(0, seekable.end(seekable.length - 1) - 6) : null;
}

function updateLive() {
  const edge = liveEdge();
  const live = edge === null || edge - video.currentTime < 6;
  $('live-btn').classList.toggle('behind', !live);
  $('live-label').textContent = live ? 'En directo' : 'Volver al directo';
}

function goLive() {
  const edge = liveEdge();
  if (edge !== null) video.currentTime = edge;
  startPlayback();
  updateLive();
}

function seekBack() {
  if (!video.seekable.length) return;
  video.currentTime = Math.max(video.seekable.start(0), video.currentTime - 10);
  updateLive();
}

/* ── What is shown over the picture ── */

function qualityLabel(height) {
  if (!height) return '';
  return height >= 2160 ? '4K' : height >= 1080 ? 'Full HD' : height >= 720 ? 'HD' : 'SD';
}

function audioLabels() {
  const names = new Intl.DisplayNames(['es'], { type: 'language', fallback: 'none' });
  const seen = {};
  return player.audioTracks.map(({ index, language }) => {
    let name = null;
    if (/^q[a-t][a-z]$/.test(language || '')) name = 'Versión original';
    else if (language && !['und', 'mul', 'mis', 'zxx'].includes(language)) {
      try { name = names.of(language); } catch { /* not a language code */ }
    }
    if (!name) return `Pista ${index + 1}`;
    name = name[0].toUpperCase() + name.slice(1);
    seen[name] = (seen[name] || 0) + 1;
    return seen[name] > 1 ? `${name} (${seen[name]})` : name;
  });
}

function closeAudioMenu() {
  $('audio-menu').hidden = true;
  $('audio-btn').setAttribute('aria-expanded', 'false');
}

// The button only exists when there is something to choose.
function renderAudio() {
  const several = player.audioTracks.length > 1;
  $('audio-btn').hidden = !several;
  $('audio-btn').disabled = player.switching || Boolean(player.recovering);
  if (!several || !player.started) closeAudioMenu();
  $('audio-menu').innerHTML = several ? audioLabels().map((label, index) =>
    `<button type="button" data-audio="${index}" aria-pressed="${index === player.audio}">${escHtml(label)}</button>`).join('') : '';
}

function showTuning(channel, message) {
  $('no-signal').hidden = true;
  $('tuning').hidden = false;
  $('tuning-number').textContent = channel.number ?? '';
  $('tuning-name').textContent = channel.name;
  $('pips').innerHTML = '';
  $('tuning-text').textContent = message || 'Buscando señal…';
  $('tuning-text').dataset.fixed = message ? '1' : '';
  $('osd').classList.remove('visible');
}

function updateTuning(sources) {
  const pips = $('pips');
  if (pips.children.length !== sources.length) pips.innerHTML = '<span></span>'.repeat(sources.length);
  sources.forEach((source, index) => { pips.children[index].className = source.state; });
  const failed = sources.filter(source => ['failed', 'incompatible'].includes(source.state)).length;
  if (!$('tuning-text').dataset.fixed && failed) {
    const text = `${failed} de ${sources.length} fuentes sin señal, probando las siguientes…`;
    if ($('tuning-text').textContent !== text) $('tuning-text').textContent = text;
  }
}

function showNoSignal(channel, tried, message) {
  detachStream();
  player.failed = true;
  $('osd').classList.remove('visible');
  $('toast').classList.remove('visible');
  $('tuning').hidden = true;
  $('no-signal').hidden = false;
  $('no-signal-title').textContent = `${channel.name} no emite ahora`;
  $('no-signal-text').textContent = message
    || (tried === 1 ? 'Su única fuente no da señal.' : `Ninguna de sus ${tried} fuentes da señal.`);
  showControls();
  onPlayerChange();
}

let osdTimer;
function showOsd(number, name) {
  // Dialling also works from the guide, with nothing on screen yet.
  ($('stage').hidden ? document.body : screenEl).append($('osd'));
  $('osd-number').textContent = number ?? '';
  $('osd-name').textContent = name;
  $('osd').classList.add('visible');
  clearTimeout(osdTimer);
  osdTimer = setTimeout(() => $('osd').classList.remove('visible'), OSD_MS);
}

let toastTimer;
function toast(message, sticky = false) {
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), sticky ? 60000 : 4000);
}

let controlsTimer;
function showControls() {
  screenEl.classList.remove('idle');
  clearTimeout(controlsTimer);
  controlsTimer = setTimeout(() => {
    // Controls and mouse pointer disappear together, also in full screen.
    if (player.started && $('audio-menu').hidden && !screenEl.querySelector('#controls :focus-visible')) screenEl.classList.add('idle');
  }, CONTROLS_HIDE_MS);
}

let lastPointer = '';
screenEl.addEventListener('pointermove', event => {
  // Hiding the pointer makes some browsers send a "move" without any movement.
  const position = `${event.screenX},${event.screenY}`;
  if (position === lastPointer) return;
  lastPointer = position;
  showControls();
});
screenEl.addEventListener('pointerdown', showControls);
screenEl.addEventListener('focusin', showControls);
video.addEventListener('dblclick', toggleFullscreen);

/* ── Sound and full screen ── */

function toggleMute() {
  video.muted = !video.muted;
  if (!video.muted && video.volume === 0) video.volume = 0.5;
}

function updateVolume() {
  const silent = video.muted || video.volume === 0;
  setIcon($('mute-btn'), silent ? 'volume-x' : 'volume-2');
  $('mute-btn').setAttribute('aria-label', silent ? 'Activar sonido' : 'Silenciar');
  $('volume').value = silent ? 0 : video.volume;
  $('volume').style.setProperty('--level', `${$('volume').value * 100}%`);
}

video.volume = prefs.read('volume', 1);
video.addEventListener('volumechange', () => {
  updateVolume();
  prefs.write('volume', video.volume);
});
$('volume').addEventListener('input', event => {
  video.volume = Number(event.target.value);
  video.muted = video.volume === 0;
});
updateVolume();

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  // The whole TV goes full screen, so the channel list can open on top.
  else if (tvEl.requestFullscreen) tvEl.requestFullscreen().catch(() => {});
  else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
}

document.addEventListener('fullscreenchange', () => {
  const full = Boolean(document.fullscreenElement);
  tvEl.classList.toggle('fullscreen', full);
  tvEl.classList.remove('guide-open');
  setIcon($('fullscreen-btn'), full ? 'minimize' : 'maximize');
  $('fullscreen-btn').setAttribute('aria-label', full ? 'Salir de pantalla completa' : 'Pantalla completa');
  showControls();
});

window.addEventListener('pagehide', () => { if (player.channel) navigator.sendBeacon('/api/release', clientId); });
// Coming back with the browser's Back button: the server already let the stream go.
window.addEventListener('pageshow', event => { if (event.persisted && player.channel) playChannel(player.channel); });
