// TV page: everything is done with the remote. The picture is always there; the
// channel list and the options bar open on top of it. Nothing uses the browser's
// focus: "focus" is a position kept here and painted in amber.
const ZAP_DELAY_MS = 450;
const GUIDE_IDLE_MS = 45000;
const BAR_IDLE_MS = 8000;
const ROW = { categories: 3.4, channels: 4.6 }; // rem, as in tv.css

let channels = [];
let channelsById = new Map();
let categories = [];
let tvStatus = { favorites: [], hiddenSections: [], signals: {}, scan: { checking: null }, version: null };
let guideVersion = null;

let mode = 'watch'; // watch, guide or bar
let category = prefs.read('tv-category', null);
let zapIds = []; // the list the current channel was chosen from
let wanted = null; // channel announced on screen but not requested yet
let column = 'channels';
let channelIndex = 0;
let actionIndex = 0;

const channelById = id => channelsById.get(id);
const signalOf = channel => tvStatus.signals[channel.id];
const isVisible = channel => Boolean(channel) && !tvStatus.hiddenSections.includes(sectionOf(channel));

/* ── Data ── */

async function loadGuide() {
  const guide = await api('/api/guide');
  channels = guide.channels;
  channelsById = new Map(channels.map(channel => [channel.id, channel]));
  categories = guide.categories;
  guideVersion = guide.version;
}

let refreshing = false;
let opening = true; // the server checks the favourites when somebody opens the TV, not later
async function readStatus() {
  tvStatus = await api(`/api/status${opening ? '?opening=1' : ''}`);
  opening = false;
}
async function refreshStatus() {
  if (refreshing || document.hidden) return;
  refreshing = true;
  try {
    await readStatus();
    if (tvStatus.version && tvStatus.version !== guideVersion) await loadGuide();
    if (mode === 'guide') renderGuide();
    if (mode === 'bar') renderBar();
  } catch (error) {
    console.warn('Status unavailable:', error.message);
  } finally {
    refreshing = false;
  }
}

/* ── What each category holds ── */

function categoryRows() {
  const visible = channels.filter(isVisible);
  const used = categories.filter(item => item.id !== 'otros' && visible.some(channel => channel.category === item.id));
  const groups = Array.from(new Set(visible.filter(channel => channel.category === 'otros').map(channel => channel.group))).sort();
  return [{ id: 'favoritos', name: 'Favoritos' }].concat(
    used,
    groups.length ? [{ title: 'Más canales' }] : [],
    groups.map(group => ({ id: `otros/${group}`, name: group }))
  );
}

function channelsOf(id) {
  if (id === 'favoritos') {
    return tvStatus.favorites.map(channelById).filter(isVisible)
      .sort((a, b) => (a.number || 9999) - (b.number || 9999));
  }
  return channels.filter(channel => sectionOf(channel) === id && isVisible(channel));
}

function currentCategory() {
  if (category && categoryRows().some(row => row.id === category) && channelsOf(category).length) return category;
  const filled = categoryRows().find(row => row.id && channelsOf(row.id).length);
  return filled ? filled.id : 'favoritos';
}

/* ── Changing channel ── */

function zapTo(channel, list) {
  if (!channel) return;
  if (list) zapIds = list.map(item => item.id);
  clearTimeout(zapTo.timer);
  wanted = null;
  if (player.channel === channel && !player.failed) { showOsd(channel.number, channel.name); return; }
  playChannel(channel);
  explainKeys();
}

// With the first channel, the first few times the app is used.
let hinting = false; // the keys are being explained
let hinted = false;
function explainKeys() {
  const hints = prefs.read('tv-hints-ok', 0);
  if (hinted || hints >= 3) return;
  hinted = true;
  hinting = true;
  prefs.write('tv-hints-ok', hints + 1);
  toast('OK  opciones        ←  lista de canales        ↑ ↓  cambiar de canal', true);
}

// Going past several channels only requests the last one.
function zapBy(step) {
  let list = zapIds.map(channelById).filter(isVisible);
  const current = wanted || player.channel;
  if (!list.includes(current)) list = channelsOf(currentCategory());
  if (!list.length) return;
  const start = list.indexOf(current);
  let index = start;
  do {
    index = (index + step + list.length) % list.length;
  } while (signalOf(list[index]) === 'down' && index !== start && list.some(channel => signalOf(channel) !== 'down'));
  zapIds = list.map(channel => channel.id);
  wanted = list[index];
  showOsd(wanted.number, wanted.name);
  clearTimeout(zapTo.timer);
  zapTo.timer = setTimeout(() => zapTo(wanted), ZAP_DELAY_MS);
}

let dialled = '';
let dialTimer;
function dial(digit) {
  dialled = (dialled + digit).slice(-3);
  const match = channels.find(channel => channel.number === Number(dialled) && isVisible(channel));
  showOsd(dialled, match ? match.name : '');
  clearTimeout(dialTimer);
  dialTimer = setTimeout(() => {
    dialled = '';
    if (!match) { showOsd('', 'No hay canal con ese número'); return; }
    setMode('watch');
    zapTo(match, channels.filter(channel => channel.number && isVisible(channel)));
  }, 1500);
}

/* ── Modes ── */

let idleTimer;
function setMode(next) {
  mode = next;
  $('guide').hidden = mode !== 'guide';
  $('bar').hidden = mode !== 'bar';
  tvEl.classList.toggle('with-bar', mode === 'bar');
  keepOpen();
}

// The list and the bar go away if nobody touches the remote.
function keepOpen() {
  clearTimeout(idleTimer);
  if (mode === 'watch' || !player.channel) return;
  idleTimer = setTimeout(() => setMode('watch'), mode === 'guide' ? GUIDE_IDLE_MS : BAR_IDLE_MS);
}

/* ── Channel list ── */

function openGuide() {
  category = currentCategory();
  // Open where the current channel is, if it can be found.
  const playing = player.channel;
  if (isVisible(playing) && !channelsOf(category).includes(playing)) category = sectionOf(playing);
  column = 'channels';
  channelIndex = Math.max(0, channelsOf(category).indexOf(playing));
  setMode('guide');
  renderGuide();
}

// Only the rows on screen exist: some categories have hundreds of channels and
// the TV is slow.
function renderRows(name, rows, focused, html) {
  const box = $(name).firstElementChild;
  const height = ROW[name];
  const rem = window.innerWidth / 96;
  const fit = Math.floor((window.innerHeight / rem - 5.4) / height);
  const first = Math.max(0, Math.min(focused - Math.floor(fit / 2), rows.length - fit));
  box.innerHTML = rows.slice(first, first + fit).map((row, offset) =>
    html(row, first + offset, `style="top:${(offset * height).toFixed(2)}rem" data-column="${name}" data-index="${first + offset}"`)).join('');
}

function renderGuide() {
  const rows = categoryRows();
  const list = channelsOf(category);
  channelIndex = Math.max(0, Math.min(channelIndex, list.length - 1));
  if (!list.length) column = 'categories';
  renderRows('categories', rows, rows.findIndex(row => row.id === category), (row, index, attributes) => {
    if (row.title) return `<div class="row title" style="${attributes.match(/top:[^"]+/)[0]}">${escHtml(row.title)}</div>`;
    const state = row.id !== category ? '' : column === 'categories' ? ' focus' : ' selected';
    return `<div class="row${state}" ${attributes}><span class="name">${escHtml(row.name)}</span></div>`;
  });
  renderRows('channels', list, channelIndex, (channel, index, attributes) => {
    const signal = tvStatus.scan.checking === channel.id ? 'checking' : signalOf(channel);
    const playing = player.channel === channel;
    const classes = [playing && 'playing', signal === 'down' && 'down', column === 'channels' && index === channelIndex && 'focus'].filter(Boolean).join(' ');
    const logo = channel.logo ? ` style="background-image:url('${escHtml(channel.logo.replace(/[\\'"\s]/g, encodeURIComponent).replace(/'/g, '%27'))}')"` : '';
    const state = playing ? 'Viendo' : { down: 'Sin señal', checking: 'Comprobando…' }[signal] || '';
    return `<div class="row channel ${classes}" ${attributes}>
      <span class="number">${escHtml(channel.number || channel.country || '')}</span><span class="logo"${logo}></span>
      <span class="name">${escHtml(channel.name)}</span>${state ? `<span class="state">${state}</span>` : signal === 'ok' ? '<span class="dot"></span>' : ''}</div>`;
  });
  $('choose').hidden = Boolean(player.channel);
  $('guide-empty').textContent = list.length ? '' : 'Aún no tienes favoritos. Añádelos con OK mientras ves un canal.';
}

function moveCategory(step) {
  const rows = categoryRows().filter(row => row.id);
  const index = rows.findIndex(row => row.id === category) + step;
  if (!rows[index]) return;
  category = rows[index].id;
  channelIndex = Math.max(0, channelsOf(category).indexOf(player.channel));
}

const guideKeys = {
  up() { if (column === 'categories') moveCategory(-1); else channelIndex--; },
  down() { if (column === 'categories') moveCategory(1); else channelIndex++; },
  // A whole page at a time.
  channelUp() { channelIndex -= 8; column = 'channels'; },
  channelDown() { channelIndex += 8; column = 'channels'; },
  left() { column = 'categories'; },
  right() { column = 'channels'; },
  ok() {
    if (column === 'categories') { column = 'channels'; return; }
    const list = channelsOf(category);
    if (!list[channelIndex]) return;
    prefs.write('tv-category', category);
    setMode('watch');
    zapTo(list[channelIndex], list);
  },
  back() {
    if (player.channel) setMode('watch');
    else leave();
  }
};

/* ── Buttons: options bar and "no signal" ── */

function buttons() {
  if (mode !== 'bar') {
    return [
      { name: 'Reintentar', run: () => { player.recoveries = []; playChannel(player.channel); } },
      { name: 'Siguiente canal', run: () => zapBy(1) },
      { name: 'Canales', run: openGuide }
    ];
  }
  const { channel } = player;
  const favorite = tvStatus.favorites.includes(channel.id);
  const busy = player.switching || Boolean(player.recovering) || !player.started;
  const list = [
    { name: 'Canales', icon: 'list-video', run: openGuide },
    { name: favorite ? 'Quitar de favoritos' : 'Favorito', icon: 'heart', on: favorite, run: () => toggleFavorite(channel.id, !favorite) }
  ];
  if (channel.sources > 1) list.push({ name: 'Cambiar fuente', icon: 'refresh-cw', off: busy, run: () => switchSource() });
  if (player.audioTracks.length > 1) {
    list.push({
      name: audioLabels()[player.audio], icon: 'languages', off: busy,
      run: () => selectAudio((player.audio + 1) % player.audioTracks.length)
    });
  }
  return list;
}

function renderButtons(element) {
  const list = buttons();
  actionIndex = Math.max(0, Math.min(actionIndex, list.length - 1));
  element.innerHTML = list.map((button, index) =>
    `<button type="button" tabindex="-1" data-action="${index}" class="${[index === actionIndex && 'focus', button.on && 'on', button.off && 'off'].filter(Boolean).join(' ')}">${
      button.icon ? icon(button.icon) : ''}${escHtml(button.name)}</button>`).join('');
}

function renderBar() {
  const { channel } = player;
  if (!channel) { setMode('watch'); return; }
  $('bar-number').textContent = channel.number || '';
  $('bar-name').textContent = channel.name;
  $('bar-info').textContent = [
    player.started && qualityLabel(player.height), `${channel.sources} ${channel.sources === 1 ? 'fuente' : 'fuentes'}`
  ].filter(Boolean).join(', ');
  renderButtons($('bar-actions'));
}

function openBar() {
  if (!player.channel) { openGuide(); return; }
  if (player.failed) return;
  actionIndex = 0;
  setMode('bar');
  renderBar();
}

async function toggleFavorite(id, favorite) {
  try {
    const shared = await api('/api/favorites', { key: `channel:${id}`, favorite }, 'PUT');
    tvStatus = Object.assign({}, tvStatus, shared);
    toast(favorite ? 'Añadido a favoritos' : 'Quitado de favoritos');
  } catch (error) {
    toast('No se ha podido guardar el favorito');
  }
  if (mode === 'bar') renderBar();
}

function pressButton() {
  const button = buttons()[actionIndex];
  if (button && !button.off) button.run();
}

const barKeys = {
  left() { if (actionIndex) actionIndex--; },
  right() { actionIndex++; },
  ok: pressButton,
  up() { setMode('watch'); },
  down() { setMode('watch'); },
  back() { setMode('watch'); }
};

/* ── Watching ── */

const watchKeys = {
  up: () => zapBy(-1),
  down: () => zapBy(1),
  ok() { if (player.failed) pressButton(); else openBar(); },
  left() { if (player.failed) moveNoSignal(-1); else openGuide(); },
  right() { if (player.failed) moveNoSignal(1); else openBar(); },
  back: leave
};

function moveNoSignal(step) {
  actionIndex += step;
  renderButtons($('no-signal-actions'));
}

const anywhere = {
  channelUp: () => zapBy(1),
  channelDown: () => zapBy(-1),
  play: goLive,
  rewind: seekBack,
  forward: goLive
};

// Pressing Back twice closes the app. In a normal browser there is nothing to close.
function leave() {
  const system = window.PalmSystem || window.webOSSystem;
  const exit = window.TvApp ? () => window.TvApp.exit() : system && (() => { if (system.platformBack) system.platformBack(); else window.close(); });
  if (!exit) return;
  if (Date.now() - (leave.at || 0) < 3000) { exit(); return; }
  leave.at = Date.now();
  toast('Pulsa atrás otra vez para salir');
}

/* ── The player tells us about changes ── */

let wasFailed = false;
function onPlayerChange() {
  if (mode === 'bar') renderBar();
  if (mode === 'guide') renderGuide();
  if (player.failed && !wasFailed) actionIndex = 0;
  if (player.failed && mode !== 'bar') renderButtons($('no-signal-actions'));
  if (player.failed && mode === 'bar') { setMode('watch'); actionIndex = 0; renderButtons($('no-signal-actions')); }
  wasFailed = player.failed;
}
function showControls() {}
function updateLive() {}

/* ── Remote control ── */

const KEYS = {
  13: 'ok', 37: 'left', 38: 'up', 39: 'right', 40: 'down', 33: 'channelUp', 34: 'channelDown',
  461: 'back', 27: 'back', 8: 'back', 415: 'play', 412: 'rewind', 417: 'forward'
};

function pressKey(code) {
  const digit = code >= 48 && code <= 57 ? code - 48 : code >= 96 && code <= 105 ? code - 96 : null;
  if (digit !== null) { dial(digit); return true; }
  const name = KEYS[code];
  if (!name) return false;
  const keys = { watch: watchKeys, guide: guideKeys, bar: barKeys }[mode];
  const before = mode;
  if (hinting) { hinting = false; $('toast').classList.remove('visible'); }
  const action = keys[name] || anywhere[name];
  if (action) action();
  if (mode === before && mode === 'guide') renderGuide();
  if (mode === before && mode === 'bar') renderBar();
  keepOpen();
  return true;
}
window.tvKey = pressKey; // the Android app sends the keys through here

document.addEventListener('keydown', event => {
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  if (pressKey(event.keyCode)) event.preventDefault();
});

/* ── LG's pointer remote ── */

document.addEventListener('mousemove', event => {
  const row = event.target.closest('[data-index]');
  const button = event.target.closest('[data-action]');
  if (row && row.dataset.column === 'channels') {
    if (column === 'channels' && channelIndex === Number(row.dataset.index)) return;
    // Rows stay where they are: moving them under the pointer would chase it.
    const focused = document.querySelector('#guide .focus');
    if (focused) focused.classList.remove('focus');
    column = 'channels';
    channelIndex = Number(row.dataset.index);
    row.classList.add('focus');
    keepOpen();
  } else if (button && actionIndex !== Number(button.dataset.action)) {
    actionIndex = Number(button.dataset.action);
    renderButtons(button.parentNode);
    keepOpen();
  }
});

document.addEventListener('click', event => {
  const row = event.target.closest('[data-index]');
  const button = event.target.closest('[data-action]');
  if (button) {
    actionIndex = Number(button.dataset.action);
    pressKey(13);
  } else if (row && row.dataset.column === 'categories') {
    category = categoryRows()[Number(row.dataset.index)].id;
    channelIndex = 0;
    column = 'channels';
    renderGuide();
    keepOpen();
  } else if (row) {
    column = 'channels';
    channelIndex = Number(row.dataset.index);
    pressKey(13);
  } else if (!event.target.closest('#guide, #bar')) {
    if (mode === 'watch') { if (!player.failed) openBar(); } else if (player.channel) setMode('watch');
  }
});

let wheelAt = 0;
document.addEventListener('wheel', event => {
  if (mode !== 'guide' || Date.now() - wheelAt < 60) return;
  wheelAt = Date.now();
  column = event.target.closest('#categories') ? 'categories' : 'channels';
  pressKey(event.deltaY > 0 ? 40 : 38);
});

/* ── Start ── */

// Hiding the app frees the stream; coming back opens the list, as when it starts.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(zapTo.timer);
    closePlayer();
    $('tuning').hidden = true;
    setMode('watch');
  } else {
    opening = true;
    refreshStatus();
    if (channels.length) openGuide();
  }
});

async function start() {
  $('tuning').hidden = false;
  for (;;) {
    try {
      await readStatus();
      await loadGuide();
      break;
    } catch (error) {
      $('tuning-text').textContent = 'No se puede leer la lista de canales. Volviendo a intentarlo…';
      await new Promise(resolve => setTimeout(resolve, 4000));
    }
  }
  setInterval(refreshStatus, 5000);
  // Nothing plays until somebody chooses: the app also opens by itself after renewing
  // LG's developer mode (tv-apps/lg-session.sh).
  $('tuning').hidden = true;
  openGuide();
}
start();
