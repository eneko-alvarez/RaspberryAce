// Mouse and touch controls over the picture.
const CONTROLS_HIDE_MS = 2500;

function updateLive() {
  const edge = liveEdge();
  const live = edge === null || edge - video.currentTime < 6;
  $('live-btn').classList.toggle('behind', !live);
  $('live-label').textContent = live ? 'En directo' : 'Volver al directo';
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
