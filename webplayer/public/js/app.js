let allChannels = [];
let grouped = {};
let subgrouped = {};
let customChannels = [];
let externalLinks = [];
let linkMatches = [];
let linkMatchesStatus = '';
let linkMatchesRequest;
let channelLoadStatus = 'loading';
let currentView = { type: 'favorites', group: null, subgroup: null };
let hls = null;
const recoveredHls = new WeakSet();
let liveStateTimer = null;
let controlsHideTimer = null;
let streamLoadTimer = null;
let streamLoadProgress = 0;
let streamLoadStartedAt = 0;
let activeChannel = null;
let userClosedPlayer = false;
let reconnectTimer = null;
let reconnectAttempt = 0;
let appMode = 'live';
let vodLoaded = false;
let vodHomeSections = [];
let vodSearchTimer = null;
const sidebarEl = document.getElementById('sidebar');
const videoEl = document.getElementById('video');
const playerShellEl = document.getElementById('player-shell');
const streamLoaderEl = document.getElementById('stream-loader');
const streamErrorEl = document.getElementById('stream-error');
const FAVORITES_KEY = 'raspberryace:favorites:v1';
const VOD_CONTINUE_KEY = 'raspberryace:vod-continue:v1';
const STREAM_RECONNECT_DELAY_MS = 1000;
let favoriteKeys = new Set();
let sharedRevision = -1;
let sharedRefreshPending = false;
let peerState = { results: {}, job: null, ttlMs: 120000 };
let peerRequestPending = false;
let peerActionPending = false;
let peerActionRevision = 0;
let peerNotice = '';
const PEER_PREFS_KEY = 'raspberryace:peer-check:v1';
let peerPrefs = { range: 'all', autoPlay: false };
try { peerPrefs = { ...peerPrefs, ...JSON.parse(localStorage.getItem(PEER_PREFS_KEY) || '{}') }; } catch {}
let peerAutoPlayJobId = null;

function setPeerPref(key, value) {
  peerPrefs[key] = value;
  try { localStorage.setItem(PEER_PREFS_KEY, JSON.stringify(peerPrefs)); } catch {}
  updatePeerDisplay();
}

// Same thirds as sliceRange() in peer-checks.js, labelled with card numbers.
function peerRangeOptions(count) {
  const size = Math.ceil(count / 3);
  const options = [['all', `Todos · ${count}`]];
  if (count >= 6) {
    for (let part = 1; part <= 3; part++) {
      const from = (part - 1) * size + 1;
      const to = Math.min(part * size, count);
      if (from <= to) options.push([String(part), `${from}–${to}`]);
    }
  }
  return options;
}

function peerRangeLabel(job) {
  if (!job || job.range === 'all') return '';
  const count = (subgrouped[job.group]?.[job.subgroup] || []).length;
  const option = peerRangeOptions(count).find(([value]) => value === job.range);
  return option ? `canales ${option[1]} · ` : '';
}

function maybeAutoPlayPeerResult() {
  const job = peerState.job;
  if (!job || job.id !== peerAutoPlayJobId || ['running', 'cancelling'].includes(job.status)) return;
  peerAutoPlayJobId = null;
  if (job.status !== 'found' || !job.foundId) return;
  const list = subgrouped[job.group]?.[job.subgroup] || allChannels;
  const ch = list.find(item => (item.contentId || '').toLowerCase() === job.foundId);
  if (ch) playChannel(ch);
}

function peerToolbarHtml() {
  return '<div id="peer-toolbar" class="peer-toolbar"></div>';
}

function updatePeerDisplay() {
  const toolbar = document.getElementById('peer-toolbar');
  const job = peerState.job;
  const busy = job && ['running', 'cancelling'].includes(job.status);
  if (toolbar) {
    const matching = job && job.group === currentView.group && job.subgroup === currentView.subgroup;
    const found = getCurrentChannels().filter(ch => peerState.results[(ch.contentId || '').toLowerCase()]?.tier === 'green').length;
    const progress = job ? `${job.completed}/${job.total} IDs${matching ? '' : ' · ' + job.group + ' / ' + job.subgroup}` : '';
    const status = { cancelling: 'Cancelando · ', cancelled: 'Cancelado · ', found: 'Vídeo encontrado · ' }[job?.status] || (busy ? 'Comprobando · ' : 'Comprobado · ');
    const message = peerNotice || (busy || matching ? status + peerRangeLabel(job) + progress : 'Solo este subgrupo · un canal cada vez');
    const options = peerRangeOptions(getCurrentChannels().length);
    const range = options.some(([value]) => value === peerPrefs.range) ? peerPrefs.range : 'all';
    const locked = busy || peerActionPending;
    const rangeSelect = options.length > 1 ? `<select aria-label="Canales a comprobar" onchange="setPeerPref('range', this.value)" ${locked ? 'disabled' : ''}>${options.map(([value, label]) => `<option value="${value}"${value === range ? ' selected' : ''}>${escHtml(label)}</option>`).join('')}</select>` : '';
    const autoPlay = `<label class="peer-option"><input type="checkbox" onchange="setPeerPref('autoPlay', this.checked)" ${peerPrefs.autoPlay ? 'checked' : ''} ${locked ? 'disabled' : ''}>Abrir el primero con vídeo</label>`;
    const toolbarHtml = `<div class="peer-actions"><button type="button" onclick="startPeerCheck()" ${locked ? 'disabled' : ''}>Check peers</button>${rangeSelect}${autoPlay}${busy ? `<button type="button" onclick="cancelPeerCheck()" ${job.status === 'cancelling' || peerActionPending ? 'disabled' : ''}>Cancelar</button>` : ''}<span role="status">${escHtml(message)}${found ? ` · ${found} con vídeo comprobado` : ''}</span></div><div class="peer-legend"><span class="peer-badge peer-green">Vídeo comprobado</span> · <span class="peer-badge peer-yellow">Arranque parcial/lento</span> · <span class="peer-badge peer-red">Sin vídeo</span> · Gris: sin comprobar o error. Atenuado: más de 2 min.</div>`;
    if (toolbar.dataset.rendered !== toolbarHtml) {
      toolbar.innerHTML = toolbarHtml;
      toolbar.dataset.rendered = toolbarHtml;
    }
  }
  document.querySelectorAll('[data-peer-id]').forEach(el => {
    const checking = busy && job.currentId === el.dataset.peerId;
    const result = checking && job.currentResult ? job.currentResult : peerState.results[el.dataset.peerId];
    const stale = result && Date.now() - result.checkedAt >= peerState.ttlMs;
    const tier = result ? result.tier : 'unknown';
    const time = result ? new Date(result.checkedAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
    const label = !el.dataset.peerId ? 'Sin ID AceStream' : checking ? (result?.tier === 'green' ? 'Vídeo detectado…' : result?.tier === 'yellow' ? 'Recibiendo vídeo…' : 'Comprobando…') : !result ? 'Sin comprobar' : `${result.reason || 'Sin medida fiable'} · ${time}${stale ? ' · anterior' : ''}`;
    el.className = `peer-badge peer-${tier}${stale ? ' peer-stale' : ''}${checking ? ' peer-checking' : ''}`;
    el.textContent = label;
    el.title = result ? `${label}${result.peers == null ? '' : ` · ${result.peers} peers`}${result.infrastructureError ? ' · ' + result.infrastructureError : ''}` : label;
  });
}

async function refreshPeerChecks() {
  if (appMode !== 'live' || (currentView.type !== 'subgroup' && !['running', 'cancelling'].includes(peerState.job?.status)) || document.hidden || peerRequestPending || peerActionPending) return;
  peerRequestPending = true;
  const revision = peerActionRevision;
  try {
    const res = await fetch('/api/peer-checks', { cache: 'no-store' });
    if (!res.ok) throw new Error('No se pudo consultar la comprobación');
    const data = await res.json();
    if (revision === peerActionRevision) { peerState = data; peerNotice = ''; maybeAutoPlayPeerResult(); }
  } catch (error) { if (revision === peerActionRevision) peerNotice = error.message; }
  finally { peerRequestPending = false; updatePeerDisplay(); }
}

async function peerAction(path, body) {
  if (peerActionPending) return;
  peerActionPending = true;
  peerActionRevision++;
  updatePeerDisplay();
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'No se pudo iniciar la comprobación');
    peerState = data;
    peerNotice = '';
    return data;
  } catch (error) { peerNotice = error.message; }
  finally { peerActionPending = false; updatePeerDisplay(); }
}

async function startPeerCheck() {
  if (currentView.type !== 'subgroup') return;
  const options = peerRangeOptions(getCurrentChannels().length);
  const range = options.some(([value]) => value === peerPrefs.range) ? peerPrefs.range : 'all';
  const data = await peerAction('/api/peer-checks', { group: currentView.group, subgroup: currentView.subgroup, range, stopOnGreen: peerPrefs.autoPlay });
  // Only the browser that started the check opens the channel.
  if (data?.job?.stopOnGreen) {
    peerAutoPlayJobId = data.job.id;
    maybeAutoPlayPeerResult();
  }
}

function cancelPeerCheck() { peerAutoPlayJobId = null; return peerAction('/api/peer-checks/cancel'); }
setInterval(refreshPeerChecks, 1000);


function toggleSidebar() { sidebarEl.classList.toggle('open'); }

function setAppMode(mode) {
  appMode = mode === 'vod' ? 'vod' : 'live';
  document.body.classList.toggle('vod-mode', appMode === 'vod');
  document.getElementById('live-tab').classList.toggle('active', appMode === 'live');
  document.getElementById('vod-tab').classList.toggle('active', appMode === 'vod');
  const search = document.getElementById('search');
  search.value = '';
  search.placeholder = appMode === 'vod' ? 'Buscar película o serie…' : 'Buscar canal o pegar AceStream ID…';
  document.getElementById('channel-count').textContent = appMode === 'vod' ? 'VOD legal' : `${allChannels.length} canales`;
  if (appMode === 'vod') {
    if (!vodLoaded) loadVodHome();
  } else {
    renderCurrentView();
    document.getElementById('channel-count').textContent = `${allChannels.length} canales`;
  }
}

async function loadVodHome() {
  const loading = document.getElementById('vod-loading');
  const error = document.getElementById('vod-error');
  const home = document.getElementById('vod-home');
  loading.style.display = 'block';
  error.style.display = 'none';
  home.style.display = 'none';

  try {
    const res = await fetch('/api/vod/home');
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    vodLoaded = true;
    vodHomeSections = data.sections || [];
    renderVodHome(vodHomeSections);
    loading.style.display = 'none';
    home.style.display = 'block';
    document.getElementById('channel-count').textContent = 'Catálogo VOD';
  } catch (e) {
    loading.style.display = 'none';
    error.style.display = 'block';
    document.getElementById('vod-error-msg').textContent = e.message;
    document.getElementById('channel-count').textContent = 'VOD no configurado';
  }
}

function renderVodHome(sections) {
  const home = document.getElementById('vod-home');
  if (!sections.length) {
    home.innerHTML = '<div id="vod-loading">No hay contenido VOD para mostrar.</div>';
    return;
  }

  const continueItems = loadVodContinueItems();
  const continueSection = continueItems.length ? vodContinueSectionHtml(continueItems) : '';
  const heroItem = sections.flatMap(section => section.items || []).find(item => item.backdrop_path) || sections[0]?.items?.[0];
  const hero = heroItem ? vodHeroHtml(heroItem) : '';
  home.innerHTML = hero + continueSection + sections.map(section => `
    <section class="vod-section">
      <h3>${escHtml(section.title)}</h3>
      <div class="vod-row">${(section.items || []).map(item => vodCardHtml(item)).join('')}</div>
    </section>
  `).join('') + '<div class="tmdb-credit">Datos e imágenes proporcionados por TMDb. La reproducción depende del proveedor VOD legal configurado.</div>';
}

function vodHeroHtml(item) {
  const bg = tmdbImage(item.backdrop_path, 'w1280');
  const url = vodDetailUrl(item);
  return `<section class="vod-hero" style="background-image:url('${escHtml(bg || '')}')">
    <div class="vod-hero-inner">
      <div class="vod-kicker">${item.media_type === 'tv' ? 'Serie' : 'Película'} destacada</div>
      <h2>${escHtml(item.title)}</h2>
      <div class="vod-meta">${vodMetaHtml(item)}</div>
      <p class="vod-overview">${escHtml(shortText(item.overview, 260) || 'Sin sinopsis disponible.')}</p>
      <a class="vod-action" href="${escHtml(url)}">Ver ficha</a>
      <a class="vod-action secondary" href="${escHtml(url)}">Detalles</a>
    </div>
  </section>`;
}

function vodCardHtml(item) {
  const poster = tmdbImage(item.poster_path, 'w342');
  const url = vodDetailUrl(item);
  const image = poster
    ? `<img class="vod-poster" src="${escHtml(poster)}" alt="" loading="lazy">`
    : `<div class="vod-poster-fallback">${escHtml(item.title)}</div>`;
  return `<a class="vod-card" href="${escHtml(url)}">
    ${image}
    <div class="vod-card-body">
      <div class="vod-title">${escHtml(item.title)}</div>
      <div class="vod-card-meta"><span>${item.media_type === 'tv' ? 'Serie' : 'Película'} · ${escHtml(vodYear(item) || 's/f')}</span><span>${vodRating(item)}</span></div>
    </div>
  </a>`;
}

function vodContinueSectionHtml(items) {
  return `<section class="vod-section">
    <h3>Seguir viendo</h3>
    <div class="vod-row">${items.map(vodContinueCardHtml).join('')}</div>
  </section>`;
}

function vodContinueCardHtml(item) {
  const poster = tmdbImage(item.poster_path, 'w342');
  const url = vodContinueUrl(item);
  const label = item.media_type === 'tv' && item.season && item.episode
    ? `T${item.season} E${item.episode}`
    : 'Película';
  const image = poster
    ? `<img class="vod-poster" src="${escHtml(poster)}" alt="" loading="lazy">`
    : `<div class="vod-poster-fallback">${escHtml(item.title)}</div>`;
  return `<a class="vod-card vod-continue-card" href="${escHtml(url)}">
    ${image}
    <div class="vod-card-body">
      <div class="vod-progress-pill">${escHtml(label)}</div>
      <div class="vod-title">${escHtml(item.title)}</div>
      <div class="vod-card-meta"><span>${escHtml(shortText(item.episode_label || 'Reanudar reproducción', 34))}</span></div>
    </div>
  </a>`;
}

function vodContinueUrl(item) {
  const params = new URLSearchParams();
  params.set('play', '1');
  if (item.season) params.set('season', item.season);
  if (item.episode) params.set('episode', item.episode);
  return `${vodDetailUrl(item)}?${params.toString()}`;
}

function loadVodContinueItems() {
  try {
    const parsed = JSON.parse(localStorage.getItem(VOD_CONTINUE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

async function openVodDetail(item) {
  window.location.href = vodDetailUrl(item);
}

async function loadChannels() {
  try {
    const res = await fetch('/api/channels');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    allChannels = data.channels;
    grouped = data.grouped;
    subgrouped = data.subgrouped || {};
    syncCustomGroup();
    document.getElementById('channel-count').textContent = `${allChannels.length} canales`;
    renderGroups();
    renderCurrentView();
    channelLoadStatus = 'ready';
  } catch(e) {
    channelLoadStatus = 'error';
    document.getElementById('error-msg').textContent = e.message;
  } finally {
    updateLiveContentVisibility();
  }
}

function updateLiveContentVisibility() {
  const links = currentView.type === 'links';
  document.getElementById('loading-state').style.display = !links && channelLoadStatus === 'loading' ? '' : 'none';
  document.getElementById('error-state').style.display = !links && channelLoadStatus === 'error' ? 'block' : 'none';
  document.getElementById('content').style.display = links || channelLoadStatus === 'ready' ? 'block' : 'none';
}

function renderGroups() {
  const ul = document.getElementById('group-list');
  const favoritesCount = getFavoriteChannels().length;

  if (currentView.group && grouped[currentView.group]) {
    const group = currentView.group;
    const subgroups = Object.keys(subgrouped[group] || {});
    ul.innerHTML = viewLi('all', null, null, '← Categorías', 'back')
      + viewLi('group', group, null, `${escHtml(group)} <span style="color:#555;font-size:11px">(${grouped[group].length})</span>`)
      + '<li class="section-label">Subgrupos</li>'
      + subgroups.map(s => viewLi('subgroup', group, s, `${escHtml(s)} <span style="color:#555;font-size:11px">(${subgrouped[group][s].length})</span>`, 'subgroup')).join('');
    return;
  }

  const groups = Object.keys(grouped);
  ul.innerHTML = viewLi('links', null, null, `↗ Links`)
    + viewLi('favorites', null, null, `♥ Favoritos <span style="color:#555;font-size:11px">(${favoritesCount})</span>`)
    + viewLi('all', null, null, '🎬 Todos')
    + groups.map(g => viewLi('group', g, null, `${escHtml(g)} <span style="color:#555;font-size:11px">(${grouped[g].length})</span>`)).join('');
}

function viewLi(type, group, subgroup, label, extraClass = '') {
  const active = isCurrentView(type, group, subgroup) ? ' active' : '';
  const klass = `${active}${extraClass ? ' ' + extraClass : ''}`.trim();
  return `<li${klass ? ` class="${klass}"` : ''} onclick="selectView(${jsArg(type)}, ${jsArg(group)}, ${jsArg(subgroup)}, this)">${label}</li>`;
}

function isCurrentView(type, group, subgroup) {
  return currentView.type === type && currentView.group === group && currentView.subgroup === subgroup;
}

function selectView(type, group, subgroup, el) {
  if (type === 'links') document.getElementById('search').value = '';
  currentView = { type, group, subgroup };
  updateLiveContentVisibility();
  document.querySelectorAll('#group-list li').forEach(l => l.classList.remove('active'));
  if (el) el.classList.add('active');
  if (window.innerWidth <= 640) sidebarEl.classList.remove('open');
  renderGroups();
  renderCurrentView();
  if (type === 'links') void refreshLinkMatches();
}

function renderCurrentView() {
  const q = document.getElementById('search').value.trim();
  if (q) { onSearch(q); return; }
  const channels = getCurrentChannels();
  renderGrid(currentView, channels);
  updatePeerDisplay();
  if (currentView.type === 'subgroup') void refreshPeerChecks();
}

function getCurrentChannels() {
  if (currentView.type === 'links') return externalLinks;
  if (currentView.type === 'favorites') return getFavoriteChannels();
  if (currentView.type === 'all') return allChannels;
  if (currentView.type === 'subgroup') return subgrouped[currentView.group]?.[currentView.subgroup] || [];
  if (currentView.type === 'group') return grouped[currentView.group] || [];
  return allChannels;
}

function renderGrid(view, channels) {
  const content = document.getElementById('content');
  if (view.type === 'links') {
    content.innerHTML = `<section class="live-section">
      <div class="section-heading"><h3>Links</h3><div class="live-chip-row"><button class="live-chip" type="button" onclick="document.getElementById('link-form').hidden = false; document.getElementById('link-name').focus()">+ Añadir</button><button class="live-chip" type="button" onclick="openLinkSettings()">Ajustes</button></div></div>
      <form id="link-form" class="link-form" hidden onsubmit="addExternalLink(event)">
        <label>Nombre<input id="link-name" name="name" required maxlength="120" autocomplete="off"></label>
        <label>Enlace HTTPS<input name="url" type="url" required maxlength="4096" placeholder="https://…"></label>
        <button class="live-chip" type="submit">Guardar</button>
        <button class="live-chip" type="button" onclick="this.form.hidden = true">Cancelar</button>
        <p class="link-error" role="alert"></p>
      </form>
      <form id="link-settings" class="link-form" hidden onsubmit="saveLinkSettings(event)">
        <label>URL de la agenda<input name="url" type="url" required maxlength="4096"></label>
        <button class="live-chip" type="submit">Guardar</button>
        <button class="live-chip" type="button" onclick="this.form.hidden = true">Cancelar</button>
        <p class="link-error" role="alert"></p>
      </form>
      <div id="link-matches">${linkMatchesHtml()}</div>
      <div class="channel-grid">${channels.map((ch, index) => cardHtml(ch, index)).join('')}</div>
    </section>`;
    return;
  }
  const hero = liveHeroHtml(view, channels);
  if (!channels.length) {
    content.innerHTML = `${hero}<section class="live-section"><div class="empty-state">Sin canales en esta selección.</div></section>`;
    return;
  }

  if (view.type === 'all') {
    const groups = Object.keys(grouped);
    content.innerHTML = hero + groups.map(g => `
      <section class="live-section">
        <div class="section-heading"><h3>${escHtml(g)}</h3><span>${grouped[g].length} canales</span></div>
        <div class="channel-grid">${grouped[g].map(ch => cardHtml(ch)).join('')}</div>
      </section>`).join('');
  } else if (view.type === 'favorites') {
    content.innerHTML = `${hero}<section class="live-section"><div class="section-heading"><h3>Favoritos</h3><span>${channels.length} canales</span></div><div class="channel-grid">${channels.map(ch => cardHtml(ch)).join('')}</div></section>`;
  } else if (view.type === 'subgroup') {
    content.innerHTML = `${hero}<section class="live-section"><div class="section-heading"><h3>${escHtml(view.group)} / ${escHtml(view.subgroup)}</h3><span>${channels.length} canales</span></div>${peerToolbarHtml()}<div class="channel-grid">${channels.map(ch => cardHtml(ch)).join('')}</div></section>`;
  } else {
    content.innerHTML = `${hero}<section class="live-section"><div class="section-heading"><h3>${escHtml(view.group)}</h3><span>${channels.length} canales</span></div><div class="channel-grid">${channels.map(ch => cardHtml(ch)).join('')}</div></section>`;
  }
}

function liveHeroHtml(view, channels) {
  const title = liveViewTitle(view);
  const subtitle = liveViewSubtitle(view, channels);
  const sampleChannels = channels.slice(0, 4);
  const chips = liveGroupChipsHtml();
  const preview = sampleChannels.length
    ? `<div class="live-hero-preview">${sampleChannels.map(livePreviewHtml).join('')}</div>`
    : '';
  return `<section class="live-hero">
    <div class="live-hero-copy">
      <div class="vod-kicker">Directo</div>
      <h2>${escHtml(title)}</h2>
      <p class="vod-overview">${escHtml(subtitle)}</p>
      ${chips}
    </div>
    ${preview}
  </section>`;
}

function liveViewTitle(view) {
  if (view.type === 'favorites') return 'Favoritos compartidos';
  if (view.type === 'all') return 'Todos los directos';
  if (view.type === 'search') return 'Buscar directos';
  if (view.type === 'subgroup') return view.subgroup;
  return view.group || 'Directos';
}

function liveViewSubtitle(view, channels) {
  const count = channels.length;
  if (view.type === 'favorites') return count ? `${count} canales listos para abrir en directo.` : 'Marca canales como favoritos para tenerlos siempre arriba.';
  if (view.type === 'search') return `${count} coincidencias encontradas en la lista actual de canales.`;
  if (view.type === 'subgroup') return `${count} canales dentro de ${view.group}, manteniendo la clasificación actual.`;
  if (view.group === 'Custom') return `${count} IDs compartidos entre dispositivos. Se eliminan automáticamente a las 4 horas de añadirlos.`;
  if (view.type === 'group') return `${count} canales en esta categoría. Usa los subgrupos para afinar la lista.`;
  return `${allChannels.length} canales disponibles, organizados por categorías y subgrupos.`;
}

function liveGroupChipsHtml() {
  const groups = Object.keys(grouped).slice(0, 8);
  if (!groups.length) return '';
  return `<div class="live-chip-row">${groups.map(group => `<button class="live-chip" type="button" onclick="selectView('group', ${jsArg(group)}, null)">${escHtml(group)}</button>`).join('')}</div>`;
}

function livePreviewHtml(ch, index) {
  if (ch.url) return `<a class="live-preview-card external-link" href="${escHtml(ch.url)}" target="_blank" rel="noopener noreferrer"><span>${index + 1}</span><span>${escHtml(ch.name)}</span></a>`;
  const logo = ch.logo
    ? `<img src="${escHtml(ch.logo)}" alt="" onerror="this.style.display='none'">`
    : '<span>TV</span>';
  return `<button class="live-preview-card" type="button" onclick="playChannel(${jsArg(ch)})">
    ${logo}
    <span>${escHtml(ch.name)}</span>
  </button>`;
}

function cardHtml(ch, index = 0) {
  if (ch.url) return `<a class="channel-card external-link" href="${escHtml(ch.url)}" target="_blank" rel="noopener noreferrer">
    <div class="ch-logo-placeholder link-number">${index + 1}</div>
    <span class="peer-badge">Enlace externo ↗</span>
    <div class="ch-name" title="Caduca: ${escHtml(new Date(ch.expiresAt).toLocaleString())}">${escHtml(ch.name)}</div>
  </a>`;
  const favorite = isFavorite(ch);
  const logo = ch.logo
    ? `<img class="ch-logo" src="${escHtml(ch.logo)}" alt="" onerror="this.outerHTML='<div class=ch-logo-placeholder>📺</div>'">`
    : `<div class="ch-logo-placeholder">📺</div>`;
  return `<div class="channel-card" onclick="playChannel(${jsArg(ch)})">
    <button class="favorite-btn${favorite ? ' active' : ''}" type="button" title="${favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}" aria-label="${favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}" onclick="toggleFavorite(event, ${jsArg(ch)})">${favorite ? '♥' : '♡'}</button>
    ${logo}
    <span class="peer-badge peer-unknown" data-peer-id="${escHtml((ch.contentId || '').toLowerCase())}">Sin comprobar</span>
    <div class="ch-name"${ch.expiresAt ? ` title="Caduca: ${escHtml(new Date(ch.expiresAt).toLocaleString())}"` : ''}>${escHtml(ch.name)}</div>
  </div>`;
}

function onSearch(q) {
  if (appMode === 'vod') {
    clearTimeout(vodSearchTimer);
    vodSearchTimer = setTimeout(() => searchVod(q), 250);
    return;
  }

  const filtered = allChannels.filter(ch => ch.name.toLowerCase().includes(q.toLowerCase()));
  document.getElementById('channel-count').textContent = `${filtered.length} canales`;
  if (!q) { renderCurrentView(); return; }
  const content = document.getElementById('content');
  content.innerHTML = `${liveHeroHtml({ type: 'search', group: null, subgroup: null }, filtered)}
    <section class="live-section">
      <div class="section-heading"><h3>Resultados: "${escHtml(q)}"</h3><span>${filtered.length} canales</span></div>
      <div class="channel-grid">${filtered.map(ch => cardHtml(ch)).join('')}</div>
    </section>`;
  updatePeerDisplay();
}

async function searchVod(q) {
  const query = q.trim();
  const home = document.getElementById('vod-home');
  if (!query) {
    if (vodHomeSections.length) renderVodHome(vodHomeSections);
    home.style.display = vodLoaded ? 'block' : 'none';
      document.getElementById('channel-count').textContent = vodLoaded ? 'Catálogo VOD' : 'VOD legal';
    return;
  }

  home.style.display = 'block';
  home.innerHTML = `<div id="vod-loading"><div class="spinner"></div>Buscando…</div>`;
  try {
    const res = await fetch(`/api/vod/search?q=${encodeURIComponent(query)}`);
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    document.getElementById('channel-count').textContent = `${data.results.length} resultados`;
    home.innerHTML = `<section class="vod-section">
      <h3>Resultados: "${escHtml(query)}"</h3>
      <div class="vod-row">${data.results.map(vodCardHtml).join('')}</div>
    </section>`;
  } catch (e) {
    document.getElementById('channel-count').textContent = 'Error VOD';
    home.innerHTML = `<div id="vod-error">No se pudo buscar.<br><small>${escHtml(e.message)}</small></div>`;
  }
}

function onSearchKeydown(event) {
  if (appMode === 'vod') return;
  if (event.key === 'Enter' && looksLikeAceInput(event.currentTarget.value)) {
    event.preventDefault();
    loadCustomChannel();
  }
}

async function loadCustomChannel() {
  const input = document.getElementById('search');
  const button = document.getElementById('custom-btn');
  const rawId = input.value.trim();
  if (!rawId) return;

  button.disabled = true;
  document.getElementById('channel-count').textContent = 'Cargando canal...';

  try {
    const res = await fetch('/api/custom-channel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: rawId })
    });
    const ch = await res.json();
    if (!res.ok || ch.error) throw new Error(ch.error || `HTTP ${res.status}`);

    await refreshSharedState();
    input.value = '';
    currentView = { type: 'group', group: 'Custom', subgroup: null };
    renderGroups();
    renderCurrentView();
    document.getElementById('channel-count').textContent = `${allChannels.length} canales`;
    playChannel(ch);
  } catch (e) {
    document.getElementById('channel-count').textContent = e.message;
  } finally {
    button.disabled = false;
  }
}

function syncCustomGroup() {
  const regularChannels = allChannels.filter(ch => ch.group !== 'Custom' || !ch.contentId);
  allChannels = [...customChannels, ...regularChannels];
  if (customChannels.length) {
    grouped.Custom = customChannels;
    subgrouped.Custom = { Manual: customChannels };
  } else {
    delete grouped.Custom;
    delete subgrouped.Custom;
  }
}

function looksLikeAceInput(value) {
  const q = value.trim();
  return /^[a-fA-F0-9]{40}$/.test(q) || /^acestream:\/\//i.test(q) || /(?:[?&](?:id|infohash)=|\/(?:content_id|pid|infohash)\/)/i.test(q);
}

function loadFavoriteKeys() {
  try {
    const parsed = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    const keys = new Set();
    if (Array.isArray(parsed)) {
      parsed.forEach(key => {
        const value = String(key || '');
        if (!value) return;
        keys.add(value);
      });
    }
    return keys;
  } catch {
    return new Set();
  }
}

async function sharedRequest(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function applySharedState(data) {
  if (data.revision <= sharedRevision) return;
  sharedRevision = data.revision;
  favoriteKeys = new Set(data.favorites);
  customChannels = data.customChannels;
  externalLinks = data.links || [];
  syncCustomGroup();
  renderGroups();
  if (appMode === 'live') {
    const openForms = document.querySelectorAll('.link-form:not([hidden])');
    const focused = document.activeElement;
    renderCurrentView();
    for (const form of openForms) {
      document.getElementById(form.id)?.replaceWith(form);
      if (form.contains(focused)) focused.focus();
    }
    if (!document.getElementById('search').value.trim()) {
      document.getElementById('channel-count').textContent = `${allChannels.length} canales`;
    }
  }
}

async function refreshSharedState() {
  applySharedState(await sharedRequest('/api/shared-state'));
}

async function initializeSharedState() {
  try {
    const legacyKeys = [...loadFavoriteKeys()];
    if (legacyKeys.length) {
      const data = await sharedRequest('/api/favorites/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ favorites: legacyKeys })
      });
      applySharedState(data);
      localStorage.removeItem(FAVORITES_KEY);
    } else {
      await refreshSharedState();
    }
  } catch (error) {
    console.error('Shared state unavailable:', error);
    document.getElementById('channel-count').textContent = 'No se pudo sincronizar: ' + error.message;
  }
  await loadChannels();
  // Each request reads the small shared state, without fetching the upstream M3U.
  setInterval(async () => {
    if (sharedRefreshPending) return;
    sharedRefreshPending = true;
    try { await refreshSharedState(); }
    catch (error) { console.error('Shared state unavailable:', error); }
    finally { sharedRefreshPending = false; }
  }, 3000);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshSharedState().catch(console.error);
});

function channelFavoriteKey(ch) {
  if (ch.streamId) return `stream:${ch.streamId}`;
  if (ch.contentId) return `content:${ch.contentId}`;
  if (ch.tvgId) return `tvg:${String(ch.tvgId).trim().toLowerCase()}`;
  if (ch.name) return `name:${exactFavoriteName(ch.name)}`;
  return null;
}

function exactFavoriteName(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();
}

function isFavorite(ch) {
  const key = channelFavoriteKey(ch);
  return Boolean(key && favoriteKeys.has(key));
}

function getFavoriteChannels() {
  return allChannels.filter(ch => isFavorite(ch));
}

async function toggleFavorite(event, chJson) {
  event.stopPropagation();
  const key = channelFavoriteKey(chJson);
  if (!key) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    applySharedState(await sharedRequest('/api/favorites', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, favorite: !favoriteKeys.has(key) })
    }));
  } catch (error) {
    document.getElementById('channel-count').textContent = 'No se pudo guardar: ' + error.message;
  } finally {
    button.disabled = false;
  }
}

function playChannel(chJson, options = {}) {
  const ch = chJson;
  clearReconnectTimer();
  if (!options.reconnecting) reconnectAttempt = 0;
  activeChannel = ch;
  userClosedPlayer = false;
  const overlay = document.getElementById('player-overlay');
  overlay.classList.add('open');
  document.getElementById('player-title').textContent = ch.name;
  document.getElementById('player-status').textContent = options.reconnecting
    ? `⚠ Error de reproducción · reintento ${reconnectAttempt}…`
    : '⏳ Iniciando…';
  const logoEl = document.getElementById('player-logo');
  if (ch.logo) { logoEl.src = ch.logo; logoEl.style.display = ''; }
  else logoEl.style.display = 'none';

  const hlsUrl = `/stream/${encodeURIComponent(ch.streamId)}/index.m3u8`;
  if (hls) {
    const previousHls = hls;
    hls = null;
    previousHls.destroy();
  }
  videoEl.removeAttribute('controls');
  if (!options.reconnecting) videoEl.muted = false;
  updateMuteButton();
  hideStreamError();
  showStreamLoader();
  startLiveStateTimer();
  showPlayerControls();

  if (Hls.isSupported()) {
    const hlsInstance = new Hls({
      lowLatencyMode: true,
      manifestLoadPolicy: { default: {
        maxTimeToFirstByteMs: 50000, maxLoadTimeMs: 60000,
        timeoutRetry: { maxNumRetry: 1, retryDelayMs: 1000, maxRetryDelayMs: 1000 },
        errorRetry: { maxNumRetry: 1, retryDelayMs: 1000, maxRetryDelayMs: 1000 }
      } }
    });
    hls = hlsInstance;
    hlsInstance.on(Hls.Events.MANIFEST_LOADING, () => updateStreamLoader(20));
    hlsInstance.on(Hls.Events.MANIFEST_LOADED, () => updateStreamLoader(45));
    hlsInstance.on(Hls.Events.FRAG_LOADING, () => updateStreamLoader(72));
    hlsInstance.on(Hls.Events.FRAG_LOADED, () => updateStreamLoader(84));
    hlsInstance.on(Hls.Events.FRAG_BUFFERED, () => updateStreamLoader(92));
    hlsInstance.loadSource(hlsUrl);
    hlsInstance.attachMedia(videoEl);
    hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
      if (hls !== hlsInstance) return;
      updateStreamLoader(65);
      goLive();
      ensureVideoPlaying();
      document.getElementById('player-status').textContent = '● En directo';
    });
    hlsInstance.on(Hls.Events.ERROR, (_, d) => {
      handleHlsPlaybackError(hlsInstance, ch, d);
    });
  } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
    updateStreamLoader(20);
    videoEl.src = hlsUrl;
    goLive();
    ensureVideoPlaying();
  }
}

function handleHlsPlaybackError(instance, channel, data) {
  if (hls !== instance || !activeChannel || activeChannel.streamId !== channel.streamId || !data.fatal) return;
  console.warn('Error HLS', data.type, data.details);
  // HLS owns MediaSource errors; allow its decoder recovery before reloading.
  if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredHls.has(instance)) {
    recoveredHls.add(instance);
    instance.recoverMediaError();
    return;
  }
  scheduleActiveChannelReload(data.details || data.type || 'error HLS');
}

function handleVideoError() {
  // HLS emits its own error with fatal/recoverable information. Reacting here
  // as well used to schedule a reload even when HLS could recover the error.
  if (hls || !activeChannel) return;
  scheduleActiveChannelReload(videoEl.error?.message || 'error del reproductor');
}

function closePlayer() {
  userClosedPlayer = true;
  activeChannel = null;
  reconnectAttempt = 0;
  clearReconnectTimer();
  document.getElementById('player-overlay').classList.remove('open');
  if (hls) { hls.destroy(); hls = null; }
  stopLiveStateTimer();
  stopControlsHideTimer();
  hideStreamLoader(true);
  hideStreamError();
  playerShellEl.classList.remove('controls-hidden');
  videoEl.pause();
  videoEl.removeAttribute('src');
  videoEl.load();
}

function seekBack10() {
  if (!videoEl.seekable.length) return;
  const start = videoEl.seekable.start(0);
  videoEl.currentTime = Math.max(start, videoEl.currentTime - 10);
  updateLiveState();
  showPlayerControls();
}

function goLive() {
  const edge = liveEdge();
  if (edge === null) return;
  videoEl.currentTime = Math.max(0, edge - 0.5);
  ensureVideoPlaying();
  updateLiveState();
  showPlayerControls();
}

function liveEdge() {
  if (!videoEl.seekable.length) return null;
  return videoEl.seekable.end(videoEl.seekable.length - 1);
}

function updateLiveState() {
  const edge = liveEdge();
  const isLive = edge === null || edge - videoEl.currentTime < 3;
  const badge = document.getElementById('live-badge');
  const goLiveBtn = document.getElementById('go-live-btn');
  badge.hidden = !isLive;
  goLiveBtn.hidden = isLive;
}

function startLiveStateTimer() {
  stopLiveStateTimer();
  updateLiveState();
  liveStateTimer = setInterval(monitorLivePlayback, 1000);
}

function stopLiveStateTimer() {
  if (!liveStateTimer) return;
  clearInterval(liveStateTimer);
  liveStateTimer = null;
}

function toggleMute() {
  videoEl.muted = !videoEl.muted;
  updateMuteButton();
  showPlayerControls();
}

function updateMuteButton() {
  document.getElementById('mute-btn').textContent = videoEl.muted || videoEl.volume === 0 ? '🔇' : '🔊';
}

function toggleFullscreen() {
  const shell = document.getElementById('player-shell');
  if (document.fullscreenElement) document.exitFullscreen();
  else if (shell.requestFullscreen) shell.requestFullscreen();
  else if (videoEl.webkitEnterFullscreen) videoEl.webkitEnterFullscreen();
  showPlayerControls();
}

function showPlayerControls() {
  playerShellEl.classList.remove('controls-hidden');
  stopControlsHideTimer();
  controlsHideTimer = setTimeout(() => {
    playerShellEl.classList.add('controls-hidden');
  }, 2500);
}

function stopControlsHideTimer() {
  if (!controlsHideTimer) return;
  clearTimeout(controlsHideTimer);
  controlsHideTimer = null;
}

function showStreamLoader() {
  streamLoadProgress = 0;
  streamLoadStartedAt = Date.now();
  streamLoaderEl.hidden = false;
  updateStreamLoader(8);
  stopStreamLoadTimer();
  streamLoadTimer = setInterval(() => {
    if (streamLoaderEl.hidden) return;
    const elapsed = Math.floor((Date.now() - streamLoadStartedAt) / 1000);
    if (elapsed >= 12 && streamLoadProgress < 92) {
      updateStreamLoader(streamLoadProgress);
    }
  }, 1000);
}

function updateStreamLoader(percent) {
  streamLoadProgress = Math.max(streamLoadProgress, Math.min(100, percent));
  document.getElementById('loader-percent').textContent = `${streamLoadProgress}%`;
}

function hideStreamLoader(immediate = false) {
  stopStreamLoadTimer();
  if (immediate) {
    streamLoaderEl.hidden = true;
    return;
  }
  updateStreamLoader(100);
  setTimeout(() => { streamLoaderEl.hidden = true; }, 250);
}

function stopStreamLoadTimer() {
  if (!streamLoadTimer) return;
  clearInterval(streamLoadTimer);
  streamLoadTimer = null;
}

function showStreamError(message) {
  stopStreamLoadTimer();
  streamErrorEl.hidden = false;
  document.getElementById('stream-error-msg').textContent = message;
  showPlayerControls();
}

function hideStreamError() {
  streamErrorEl.hidden = true;
}

function reloadActiveChannel() {
  scheduleActiveChannelReload('el directo ha finalizado');
}

function scheduleActiveChannelReload(reason) {
  if (userClosedPlayer || !activeChannel) return;
  if (reconnectTimer) return;
  reconnectAttempt += 1;
  document.getElementById('player-status').textContent = `⚠ Error de reproducción · reintento ${reconnectAttempt}…`;
  hideStreamError();
  showStreamLoader();
  const channel = activeChannel;
  console.warn(`Recargando ${channel.name}: ${reason}`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!userClosedPlayer && activeChannel?.streamId === channel.streamId) {
      playChannel(channel, { reconnecting: true });
    }
  }, STREAM_RECONNECT_DELAY_MS);
}

function clearReconnectTimer() {
  if (!reconnectTimer) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function monitorLivePlayback() {
  updateLiveState();
  if (userClosedPlayer || !activeChannel || reconnectTimer) return;

  if (videoEl.paused && !videoEl.ended) ensureVideoPlaying();
}

function ensureVideoPlaying() {
  if (userClosedPlayer || !activeChannel || !videoEl.paused) return;
  const playPromise = videoEl.play();
  if (playPromise) playPromise.catch(() => {});
}

document.getElementById('player-overlay').addEventListener('click', e => { if (e.target === e.currentTarget) closePlayer(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  closePlayer();
});
playerShellEl.addEventListener('mousemove', showPlayerControls);
playerShellEl.addEventListener('touchstart', showPlayerControls, { passive: true });
videoEl.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
videoEl.addEventListener('click', e => {
  e.preventDefault();
  e.stopPropagation();
  ensureVideoPlaying();
});
videoEl.addEventListener('timeupdate', updateLiveState);
videoEl.addEventListener('volumechange', updateMuteButton);
videoEl.addEventListener('loadedmetadata', () => updateStreamLoader(68));
videoEl.addEventListener('canplay', () => updateStreamLoader(95));
videoEl.addEventListener('playing', () => {
  clearReconnectTimer();
  reconnectAttempt = 0;
  document.getElementById('player-status').textContent = '● En directo';
  hideStreamLoader();
});
videoEl.addEventListener('pause', ensureVideoPlaying);
videoEl.addEventListener('ended', reloadActiveChannel);
videoEl.addEventListener('error', handleVideoError);
videoEl.addEventListener('waiting', () => {
  if (!streamLoaderEl.hidden) updateStreamLoader(streamLoadProgress);
});

function tmdbImage(path, size) {
  return path ? `https://image.tmdb.org/t/p/${size}${path}` : null;
}

function vodYear(item) {
  const date = item.release_date || item.first_air_date || '';
  return date ? date.slice(0, 4) : '';
}

function vodRating(item) {
  const value = Number(item.vote_average || 0);
  return value > 0 ? `★ ${value.toFixed(1)}` : '★ -';
}

function vodDetailUrl(item) {
  const mediaType = item.media_type === 'tv' ? 'tv' : 'movie';
  return `/vod/${encodeURIComponent(mediaType)}/${encodeURIComponent(item.tmdb_id)}`;
}

function vodMetaHtml(item) {
  return `<span>${item.media_type === 'tv' ? 'Serie' : 'Película'}</span><span>${escHtml(vodYear(item) || 'Sin fecha')}</span><span>${vodRating(item)}</span>`;
}

function shortText(value, max) {
  const text = String(value || '').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trim()}…`;
}

function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function jsArg(value) { return escHtml(JSON.stringify(value)); }

initializeSharedState();
if (window.location.hash === '#vod') setAppMode('vod');

async function addExternalLink(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const data = await sharedRequest('/api/links', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: form.elements.name.value, url: form.elements.url.value })
    });
    form.hidden = true;
    applySharedState(data);
  } catch (error) {
    form.querySelector('.link-error').textContent = error.message;
  } finally { button.disabled = false; }
}

function linkMatchesHtml() {
  const categories = new Map();
  for (const match of linkMatches) {
    const category = match.categoria || 'Sin categoría';
    if (!categories.has(category)) categories.set(category, []);
    categories.get(category).push(match);
  }
  const sections = [...categories].map(([category, matches]) => `
    <section class="link-match-category">
      <div class="section-heading"><h4>${escHtml(category)}</h4></div>
      <div class="channel-grid">${matches.map(linkMatchHtml).join('')}</div>
    </section>`).join('');
  return `<div class="link-match-status" role="status">${escHtml(linkMatchesStatus)}</div>${sections}`;
}

function linkMatchHtml(match) {
  const options = Object.entries(match.opciones || {}).flatMap(([name, href]) => {
    try {
      const url = new URL(href);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
        return [`<a class="live-chip" href="${escHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escHtml(name)}</a>`];
      }
    } catch {}
    return [];
  });
  return `<article class="channel-card link-match">
    <h5>${escHtml(match.partido)}</h5>
    <div class="live-chip-row">${options.join('') || '<span class="link-error">sin opciones</span>'}</div>
  </article>`;
}

function updateLinkMatches() {
  const section = document.getElementById('link-matches');
  if (section) section.innerHTML = linkMatchesHtml();
}

async function refreshLinkMatches() {
  const request = {};
  linkMatchesRequest = request;
  linkMatches = [];
  linkMatchesStatus = 'Cargando partidos…';
  updateLinkMatches();
  try {
    const matches = await sharedRequest('/api/links/matches', { method: 'POST' });
    if (linkMatchesRequest !== request) return;
    linkMatches = matches;
    linkMatchesStatus = matches.length ? '' : 'No se encontraron partidos.';
  } catch (error) {
    if (linkMatchesRequest !== request) return;
    linkMatchesStatus = error.message;
  }
  updateLinkMatches();
}

async function openLinkSettings() {
  const form = document.getElementById('link-settings');
  if (!form.hidden) {
    form.elements.url.focus();
    return;
  }
  const button = form.querySelector('[type="submit"]');
  const status = form.querySelector('.link-error');
  form.hidden = false;
  form.elements.url.value = '';
  status.textContent = '';
  button.disabled = true;
  try {
    const { url } = await sharedRequest('/api/links/settings');
    if (!form.elements.url.value) form.elements.url.value = url;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
    if (!form.hidden) form.elements.url.focus();
  }
}

async function saveLinkSettings(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    await sharedRequest('/api/links/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: form.elements.url.value })
    });
    form.hidden = true;
    if (currentView.type === 'links') void refreshLinkMatches();
  } catch (error) {
    form.querySelector('.link-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
