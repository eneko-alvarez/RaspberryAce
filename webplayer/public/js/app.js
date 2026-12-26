// TV guide: categories, channel list, search, favourites and remote-style keys.
let channels = [];
let channelsById = new Map();
let categories = [];
let tvStatus = { revision: -1, favorites: [], hiddenSections: [], links: [], signals: {}, scan: { job: null, checking: null }, version: null };
let guideVersion = null;
let guideError = '';
let appMode = 'live';
let view = prefs.read('view', null) || { category: null, group: null };
let hideDown = prefs.read('hide-down', false);
let visibleIds = []; // order used by channel up / down

/* ── Data ── */

async function loadGuide() {
  try {
    const guide = await api('/api/guide');
    channels = guide.channels.map(channel => ({ ...channel, text: normalizeText(`${channel.name} ${channel.country || ''}`) }));
    channelsById = new Map(channels.map(channel => [channel.id, channel]));
    categories = guide.categories;
    guideVersion = guide.version;
    guideError = '';
  } catch (error) {
    guideError = error.message;
  }
  renderGuide();
}

let statusPending = false;
let opening = true; // the server checks the favourites when somebody opens the TV, not later
async function refreshStatus() {
  if (statusPending || document.hidden || appMode === 'vod') return;
  statusPending = true;
  try {
    applyStatus(await api(`/api/status${opening ? '?opening=1' : ''}`));
    opening = false;
  }
  catch (error) { console.warn('Status unavailable:', error.message); }
  finally { statusPending = false; }
}

function applyStatus(next) {
  const changed = next.favorites.join() !== tvStatus.favorites.join() || next.hiddenSections.join() !== tvStatus.hiddenSections.join();
  const signalsChanged = JSON.stringify(next.signals) !== JSON.stringify(tvStatus.signals);
  tvStatus = next;
  externalLinks = next.links;
  renderSharedLinks(externalLinks);
  if (guideVersion && next.version && next.version !== guideVersion) { loadGuide(); return; }
  if (changed || (signalsChanged && hideDown)) renderGuide();
  else updateSignals();
  renderScan();
  updateNow();
}

/* ── Guide ── */

function normalizeText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const isFavorite = id => tvStatus.favorites.includes(id);
const inOrder = ids => ids.map(id => channelsById.get(id)).filter(Boolean);
const byDial = (a, b) => (a.number ?? 9999) - (b.number ?? 9999);
const isDown = channel => tvStatus.signals[channel.id] === 'down';
const isHidden = channel => tvStatus.hiddenSections.includes(sectionOf(channel));
// Group of "Más canales" that holds whatever is hidden. Only this page has it.
const HIDDEN_GROUP = '.';

function visibleCategories() {
  return categories.filter(item => channels.some(channel => channel.category === item.id && (item.id === 'otros' || !isHidden(channel))));
}

function currentCategory() {
  const wanted = view.category;
  const visible = visibleCategories();
  if (['favoritos', 'links'].includes(wanted) || visible.some(item => item.id === wanted)) return wanted;
  return tvStatus.favorites.length || !visible.length ? 'favoritos' : visible[0].id;
}

function groupNames() {
  const names = [...new Set(channels.filter(channel => channel.category === 'otros' && !isHidden(channel)).map(channel => channel.group))]
    .sort((a, b) => a.localeCompare(b, 'es'));
  return channels.some(isHidden) ? [...names, HIDDEN_GROUP] : names;
}

// Name of a section as the guide shows it.
function sectionName(section) {
  return section.startsWith('otros/') ? section.slice(6) : categories.find(item => item.id === section)?.name || section;
}

function sectionIds() {
  const ids = new Set(channels.map(sectionOf));
  const groups = [...ids].filter(id => id.startsWith('otros/')).sort((a, b) => a.localeCompare(b, 'es'));
  return [...categories.map(item => item.id).filter(id => ids.has(id)), ...groups];
}

// What the list shows now: [{ title, channels }]
function guideSections() {
  const query = $('search').value.trim();
  if (appMode === 'live' && query) {
    const words = normalizeText(query).split(' ').filter(Boolean);
    const matches = channels.filter(channel => !isHidden(channel)).filter(channel => String(channel.number) === query || (words.length && words.every(word => channel.text.includes(word))));
    return [{ title: '', channels: matches, search: true }];
  }
  const category = currentCategory();
  if (category === 'favoritos') {
    return [{ title: '', channels: inOrder(tvStatus.favorites).filter(channel => !isHidden(channel)).sort(byDial), favorites: true }];
  }
  const list = channels.filter(channel => channel.category === category);
  if (category !== 'otros') return [{ title: '', channels: list }];
  const groups = groupNames();
  const group = groups.includes(view.group) ? view.group : groups.includes('Deportes') ? 'Deportes' : groups[0];
  if (group === HIDDEN_GROUP) {
    return sectionIds().filter(section => tvStatus.hiddenSections.includes(section))
      .map(section => ({ title: sectionName(section), channels: channels.filter(channel => sectionOf(channel) === section), group }));
  }
  return [{ title: '', channels: list.filter(channel => channel.group === group), group }];
}

function looksLikeAceId(value) {
  const text = value.trim();
  return /^[a-f0-9]{40}$/i.test(text) || /^acestream:\/\//i.test(text) || /(?:[?&](?:id|infohash)=|\/(?:content_id|pid|infohash)\/)/i.test(text);
}

function rowHtml(channel) {
  const logo = channel.logo
    ? `<img src="${escHtml(channel.logo)}" alt="" width="56" height="36" loading="lazy" referrerpolicy="no-referrer">` : '';
  const favorite = isFavorite(channel.id);
  const detail = channel.expiresAt
    ? `Caduca a las ${new Date(channel.expiresAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}` : '';
  return `<li class="channel" data-id="${escHtml(channel.id)}">
    <button class="channel-play" type="button">
      <span class="number${channel.number ? '' : ' country'}">${escHtml(channel.number ?? channel.country ?? '')}</span>
      <span class="logo">${logo}</span>
      <span class="channel-text"><span class="channel-name">${escHtml(channel.name)}</span><span class="channel-detail" data-detail="${escHtml(detail)}">${escHtml(detail)}</span></span>
      <span class="signal"></span>
    </button>
    <button class="favorite" type="button" aria-pressed="${favorite}" aria-label="${favorite ? 'Quitar' : 'Añadir'} ${escHtml(channel.name)} ${favorite ? 'de' : 'a'} favoritos">${icon('heart', 'heart')}</button>
  </li>`;
}

function renderGuide() {
  const list = $('guide-list');
  const query = $('search').value.trim();
  const category = query ? null : currentCategory();
  const chip = (id, name, active, kind) => `<button class="chip" type="button" data-${kind}="${escHtml(id)}" aria-pressed="${active}">${escHtml(name)}</button>`;
  $('categories').innerHTML = [{ id: 'favoritos', name: 'Favoritos' }, ...visibleCategories(), { id: 'links', name: 'Links' }]
    .map(item => chip(item.id, item.name, item.id === category, 'category')).join('');
  const links = category === 'links';
  $('links').hidden = !links;
  list.hidden = $('guide-tools').hidden = links;
  if (links) { $('groups').hidden = true; return; } // the channel keys go on with the last list
  if (!channels.length) {
    list.innerHTML = guideError
      ? `<div class="empty"><p>${escHtml(guideError)}</p><button class="btn primary" type="button" data-reload>Volver a cargar</button></div>`
      : `<ul class="rows" aria-label="Cargando canales">${'<li class="channel skeleton"></li>'.repeat(12)}</ul>`;
    return;
  }
  const sections = guideSections();
  const [first] = sections;
  $('groups').hidden = !first.group;
  $('groups').innerHTML = first.group ? groupNames().map(name => chip(name, name, name === first.group, 'group')).join('') : '';

  if (first.search && looksLikeAceId(query)) {
    visibleIds = [];
    list.innerHTML = `<div class="empty"><p>Esto es un ID de AceStream.</p><button class="btn primary" type="button" data-custom>${icon('play')}Reproducir este ID</button><p class="form-error" role="alert"></p></div>`;
    return;
  }
  const playing = player.channel?.id;
  const shown = sections.map(section => ({
    ...section,
    rows: hideDown ? section.channels.filter(channel => !isDown(channel) || channel.id === playing) : section.channels
  }));
  visibleIds = shown.flatMap(section => section.rows.map(channel => channel.id));
  list.innerHTML = shown.map(section => {
    const title = section.title ? `<h2>${escHtml(section.title)}</h2>` : '';
    if (section.rows.length) return `${title}<ul class="rows">${section.rows.map(rowHtml).join('')}</ul>`;
    if (section.search) return `<div class="empty"><p>No hay ningún canal con “${escHtml(query)}”.</p></div>`;
    if (section.channels.length) return `${title}<div class="empty"><p>Ningún canal de esta sección tiene señal ahora.</p><button class="btn" type="button" data-show-down>Mostrar todos</button></div>`;
    if (section.favorites) return `${title}<div class="empty"><p>Pulsa el corazón de un canal para tenerlo aquí.</p><button class="btn primary" type="button" data-category="${escHtml(visibleCategories()[0]?.id || 'otros')}">Ver canales</button></div>`;
    return '';
  }).join('');
  updateSignals();
  markPlaying();
  renderScan();
}

function updateSignals() {
  const checking = tvStatus.scan.checking;
  for (const row of document.querySelectorAll('#guide-list [data-id]')) {
    const signal = row.dataset.id === checking ? 'checking' : tvStatus.signals[row.dataset.id] || 'unknown';
    if (row.dataset.signal === signal) continue;
    row.dataset.signal = signal;
    const text = { ok: 'Con señal', checking: 'Comprobando…' }[signal] || '';
    row.querySelector('.signal').innerHTML = text ? `<span class="sr-only">${text}</span>` : '';
    row.querySelector('.signal').title = text;
    const detail = row.querySelector('.channel-detail');
    detail.textContent = signal === 'down' ? 'Sin señal' : detail.dataset.detail;
  }
}

function markPlaying() {
  for (const row of document.querySelectorAll('#guide-list [data-id]')) {
    const active = row.dataset.id === player.channel?.id;
    row.classList.toggle('playing', active);
    const button = row.querySelector('.channel-play');
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function renderScan() {
  const { job } = tvStatus.scan;
  const running = job?.status === 'running';
  $('scan-label').textContent = running ? 'Parar' : 'Comprobar señal';
  $('scan-btn').classList.toggle('running', running);
  const text = !job || job.status === 'cancelled' ? ''
    : running ? `${job.label}: ${job.done} de ${job.total}, ${job.found} con señal`
      : `${job.label}: ${job.found} de ${job.total} con señal`;
  if ($('scan-status').textContent !== text) $('scan-status').textContent = text;
}

async function toggleScan() {
  try {
    const running = tvStatus.scan.job?.status === 'running';
    const sections = guideSections();
    const label = sections[0].search ? 'Búsqueda' : sections[0].group || (currentCategory() === 'favoritos' ? 'Favoritos' : categories.find(item => item.id === currentCategory())?.name);
    const ids = [...new Set(sections.flatMap(section => section.channels.map(channel => channel.id)))];
    const scan = running ? await api('/api/scan/cancel', {}) : await api('/api/scan', { label, channelIds: ids });
    applyStatus({ ...tvStatus, scan });
  } catch (error) {
    $('scan-status').textContent = error.message;
  }
}

function selectView(category, group = null) {
  view = { category, group };
  // The page never opens there by itself.
  if (group !== HIDDEN_GROUP && category !== 'links') prefs.write('view', view);
  $('search').value = '';
  renderGuide();
  if (category === 'links') openLinkMatches();
  $('guide-list').scrollTop = 0;
  document.querySelector('#guide-head .chip[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

async function toggleFavorite(id) {
  const favorite = !isFavorite(id);
  try {
    applyStatus({ ...tvStatus, ...await api('/api/favorites', { key: `channel:${id}`, favorite }, 'PUT') });
  } catch (error) {
    $('scan-status').textContent = `No se pudo guardar el favorito: ${error.message}`;
  }
}

/* ── Settings ── */

function renderSettings() {
  const ids = sectionIds();
  const row = id => `<label class="setting"><input type="checkbox" data-section="${escHtml(id)}"${tvStatus.hiddenSections.includes(id) ? ' checked' : ''}><span>${escHtml(sectionName(id))}</span><span class="muted">${channels.filter(channel => sectionOf(channel) === id).length}</span></label>`;
  const block = (title, list) => list.length ? `<fieldset><legend>${title}</legend>${list.map(row).join('')}</fieldset>` : '';
  $('settings-sections').innerHTML = block('Principales', ids.filter(id => id !== 'custom' && !id.startsWith('otros/'))) + block('Más canales', ids.filter(id => id.startsWith('otros/')));
}

async function toggleSection(input) {
  $('settings-error').textContent = '';
  try {
    applyStatus({ ...tvStatus, ...await api('/api/sections', { section: input.dataset.section, hidden: input.checked }, 'PUT') });
  } catch (error) {
    input.checked = !input.checked;
    $('settings-error').textContent = `No se ha podido guardar: ${error.message}`;
  }
}

async function playCustomId() {
  try {
    const { channelId } = await api('/api/custom-channel', { id: $('search').value.trim() });
    await loadGuide();
    selectView('custom');
    zapTo(channelId);
  } catch (error) {
    const message = document.querySelector('#guide-list .form-error');
    if (message) message.textContent = error.message;
  }
}

/* ── Zapping ── */

function zapTo(id) {
  const channel = channelsById.get(id);
  if (!channel) return;
  tvEl.classList.remove('guide-open');
  if (player.channel?.id === id && !player.failed) return;
  playChannel(channel);
}

function zapBy(step) {
  if (!visibleIds.length) return;
  const index = visibleIds.indexOf(player.channel?.id);
  const next = index < 0 ? (step > 0 ? 0 : visibleIds.length - 1) : (index + step + visibleIds.length) % visibleIds.length;
  zapTo(visibleIds[next]);
  document.querySelector('#guide-list .playing')?.scrollIntoView({ block: 'nearest' });
}

let dialled = '';
let dialTimer;
function dial(digit) {
  dialled = (dialled + digit).slice(-3);
  const match = channels.find(channel => channel.number === Number(dialled) && !isHidden(channel));
  showOsd(dialled, match?.name || '');
  clearTimeout(dialTimer);
  dialTimer = setTimeout(() => {
    dialled = '';
    if (match) zapTo(match.id);
    else showOsd('', 'No hay canal con ese número');
  }, 1300);
}

// Called by the player whenever the channel, link or state changes.
function onPlayerChange() {
  const { channel } = player;
  $('stage').hidden = !channel;
  const opening = Boolean(channel) && !tvEl.classList.contains('watching');
  tvEl.classList.toggle('watching', Boolean(channel));
  if (!channel) closeSources();
  updateNow();
  markPlaying();
  // The list has just moved next to the picture: keep the chosen channel in view.
  if (opening) document.querySelector('#guide-list .playing')?.scrollIntoView({ block: 'nearest' });
  document.title = channel ? `${channel.name} | AceStream TV` : 'AceStream TV';
  if ('mediaSession' in navigator && channel) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: channel.name, artist: 'AceStream TV' });
  }
  if (!$('sources').hidden) renderSources();
  renderAudio();
}

function updateNow() {
  const { channel } = player;
  if (!channel) return;
  $('now-number').textContent = channel.number ?? '';
  $('now-name').textContent = channel.name;
  const count = `${channel.sources} ${channel.sources === 1 ? 'fuente' : 'fuentes'}`;
  $('now-info').textContent = player.started ? [qualityLabel(player.height), count].filter(Boolean).join(', ') : count;
  const favorite = isFavorite(channel.id);
  $('now-favorite').setAttribute('aria-pressed', favorite);
  $('now-favorite').title = favorite ? 'Quitar de favoritos' : 'Añadir a favoritos';
  for (const button of document.querySelectorAll('[data-action="switch"]')) button.disabled = player.switching || Boolean(player.recovering);
}

/* ── Choosing a link by hand ── */

function closeSources() {
  $('sources').hidden = true;
  $('sources-btn').setAttribute('aria-expanded', 'false');
}

async function renderSources() {
  const { channel } = player;
  if (!channel) return;
  try {
    const sources = await api(`/api/channels/${encodeURIComponent(channel.id)}/sources`);
    if (player.channel !== channel) return;
    $('sources').innerHTML = sources.map(source => {
      const active = source.id === player.sourceId;
      const state = active ? 'En pantalla' : { ok: 'Con señal', down: 'Sin señal' }[source.state] || '';
      return `<li><button type="button" data-source="${escHtml(source.id)}" class="${active ? 'active' : ''}" data-signal="${source.state}"${active ? ' aria-current="true"' : ''}>
        <span class="source-name">${escHtml(source.provider || 'Fuente')} <span class="muted">${escHtml(source.id.slice(0, 4))}</span></span>
        <span class="muted">${escHtml(qualityLabel(source.height))}</span><span class="source-state">${state}</span></button></li>`;
    }).join('');
  } catch (error) {
    $('sources').innerHTML = `<li class="muted">${escHtml(error.message)}</li>`;
  }
}

/* ── Sections of the page ── */

// Each title of the VOD has its own address; the sections only have a mark.
function route(back = false) {
  const match = location.pathname.match(/^\/vod\/(movie|tv)\/(\d+)$/);
  if (!match) { setAppMode(location.hash.slice(1), null, back); return; }
  const play = new URLSearchParams(location.search).get('play') === '1';
  // Reloading or coming back does not play again.
  if (play) history.replaceState(history.state, '', location.pathname);
  setAppMode('vod', { type: match[1], id: match[2], play });
}

function setAppMode(mode, title = null, back = false) {
  const fromVod = appMode === 'vod';
  appMode = mode === 'vod' ? 'vod' : 'live';
  if (appMode !== 'live') closePlayer();
  closeVodTitle();
  document.title = 'AceStream TV';
  document.body.classList.toggle('vod-mode', appMode === 'vod');
  tvEl.hidden = appMode !== 'live';
  for (const tab of document.querySelectorAll('.mode-tab')) {
    const active = tab.dataset.mode === appMode;
    tab.classList.toggle('active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  $('search').value = '';
  $('settings-btn').hidden = appMode !== 'live';
  $('search').placeholder = matchMedia('(max-width: 599px)').matches ? 'Buscar…' : appMode === 'vod' ? 'Buscar película o serie…' : 'Buscar canal o pegar ID…';
  $('channel-count').textContent = '';
  if (!title) history.replaceState(history.state, '', appMode === 'live' ? '/' : `/#${appMode}`);
  window.scrollTo(0, 0);
  if (title) showVodTitle(title.type, title.id, title.play);
  else if (appMode === 'vod') {
    // Coming back from a title keeps the search and the place.
    if (back) $('search').value = vod.query;
    else if (vod.query) { vod.query = ''; if (vod.home) refreshVodList(); }
    showVodHome();
  }
  if (appMode !== 'live') return;
  if (mode === 'links') selectView('links'); // its address when it was a section
  else renderGuide();
  if (fromVod) { opening = true; refreshStatus(); }
}

/* ── Events ── */

const actions = {
  previous: () => zapBy(-1),
  next: () => zapBy(1),
  live: goLive,
  back: seekBack,
  switch: () => switchSource(),
  mute: toggleMute,
  audio: () => {
    const open = $('audio-menu').hidden;
    $('audio-menu').hidden = !open;
    $('audio-btn').setAttribute('aria-expanded', open);
    showControls();
  },
  fullscreen: toggleFullscreen,
  guide: () => {
    if (tvEl.classList.toggle('guide-open')) document.querySelector('#guide-list .playing')?.scrollIntoView({ block: 'center' });
  },
  close: closePlayer
};

document.addEventListener('click', event => {
  if (!event.target.closest('#audio-menu, #audio-btn')) closeAudioMenu();
  const target = selector => event.target.closest(selector);
  let element;
  if ((element = target('[data-action]'))) actions[element.dataset.action]();
  else if ((element = target('[data-mode]'))) setAppMode(element.dataset.mode);
  else if ((element = target('[data-category]'))) selectView(element.dataset.category);
  else if ((element = target('[data-group]'))) selectView('otros', element.dataset.group);
  else if ((element = target('.channel .favorite'))) toggleFavorite(element.closest('[data-id]').dataset.id);
  else if ((element = target('.channel-play'))) zapTo(element.closest('[data-id]').dataset.id);
  else if (target('[data-custom]')) playCustomId();
  else if (target('[data-reload]')) loadGuide();
  else if ((element = target('[data-source]'))) { if (element.dataset.source !== player.sourceId) switchSource(element.dataset.source); }
  else if ((element = target('[data-audio]'))) { closeAudioMenu(); selectAudio(Number(element.dataset.audio)); }
  else if (target('[data-show-down]')) { hideDown = false; $('hide-down').checked = false; prefs.write('hide-down', false); renderGuide(); }
});

$('settings-btn').addEventListener('click', () => { $('settings-error').textContent = ''; renderSettings(); $('settings').showModal(); });
$('settings-close').addEventListener('click', () => $('settings').close());
$('settings').addEventListener('change', event => { if (event.target.dataset.section) toggleSection(event.target); });
// The click on the dialog itself is the click outside its contents.
$('settings').addEventListener('click', event => { if (event.target === $('settings')) $('settings').close(); });
$('now-favorite').addEventListener('click', () => toggleFavorite(player.channel.id));
$('retry-btn').addEventListener('click', () => { player.recoveries = []; playChannel(player.channel); });
$('skip-btn').addEventListener('click', () => zapBy(1));
$('scan-btn').addEventListener('click', toggleScan);
$('sources-btn').addEventListener('click', () => {
  const open = $('sources').hidden;
  $('sources').hidden = !open;
  $('sources-btn').setAttribute('aria-expanded', open);
  if (open) renderSources();
});
$('hide-down').checked = hideDown;
$('hide-down').addEventListener('change', event => {
  hideDown = event.target.checked;
  prefs.write('hide-down', hideDown);
  renderGuide();
});
// A logo that does not load leaves its place empty instead of a broken image.
$('guide-list').addEventListener('error', event => { if (event.target.tagName === 'IMG') event.target.remove(); }, true);

$('search').addEventListener('input', event => {
  if (appMode !== 'vod') { renderGuide(); return; }
  searchVod(event.target.value);
});
$('search').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.target.value = ''; event.target.dispatchEvent(new Event('input')); event.target.blur(); }
  if (event.key !== 'Enter' || appMode !== 'live') return;
  event.preventDefault();
  if (looksLikeAceId(event.target.value)) playCustomId();
  else if (visibleIds.length && event.target.value.trim()) { event.target.blur(); zapTo(visibleIds[0]); }
});

// The keyboard works like a remote control.
document.addEventListener('keydown', event => {
  if (appMode !== 'live' || $('settings').open || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.matches('input:not([type="checkbox"]), textarea, select')) return;
  if (/^\d$/.test(event.key)) { dial(event.key); return; }
  if (event.key === '/') { event.preventDefault(); $('search').focus(); return; }
  if (!player.channel) return;
  const inList = event.target.closest('#guide, #sources') && !document.fullscreenElement;
  const keys = {
    PageUp: actions.previous, PageDown: actions.next,
    ...(!inList && { ArrowUp: actions.previous, ArrowDown: actions.next, ArrowLeft: actions.back, ArrowRight: actions.live }),
    f: actions.fullscreen, m: actions.mute, s: actions.switch,
    a: () => { if (player.audioTracks.length > 1) selectAudio((player.audio + 1) % player.audioTracks.length); },
    g: () => { if (document.fullscreenElement) actions.guide(); },
    Escape: () => {
      if (!$('audio-menu').hidden) closeAudioMenu();
      else if (tvEl.classList.contains('guide-open')) tvEl.classList.remove('guide-open');
      else if (!$('sources').hidden) closeSources();
      else if (!document.fullscreenElement) closePlayer();
    }
  };
  const action = keys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
  if (!action) return;
  event.preventDefault();
  action();
  if (player.channel) showControls();
});

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('previoustrack', () => zapBy(-1));
  navigator.mediaSession.setActionHandler('nexttrack', () => zapBy(1));
}
document.addEventListener('visibilitychange', () => { opening = true; refreshStatus(); });
window.addEventListener('popstate', () => {
  const scroll = vod.scroll;
  route(true);
  if (appMode === 'vod' && title === null && !$('vod-home').hidden) window.scrollTo(0, scroll);
});

async function start() {
  initLinks();
  route();
  await refreshStatus();
  await loadGuide();
  setInterval(refreshStatus, 3000);
}
start();
