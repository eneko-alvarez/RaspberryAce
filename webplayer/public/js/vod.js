// VOD: the catalogue. The page of each title and its player are in vod-title.js.
const vodEl = $('vod-content');
const vod = { home: null, library: { titles: {}, pending: [] }, type: 'all', genre: null, query: '', page: 0, request: 0, scroll: 0 };
let vodSearchTimer;

const vodKey = item => `${item.media_type}:${item.tmdb_id}`;
const vodEntry = item => vod.library.titles[vodKey(item)];
const vodUrl = item => `/vod/${item.media_type}/${item.tmdb_id}`;
const vodYear = item => (item.release_date || item.first_air_date || '').slice(0, 4);
const vodImage = (path, size) => `https://image.tmdb.org/t/p/${size}${path}`;
const vodScore = value => value > 0 ? value.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '';
const todayIso = () => new Date().toLocaleDateString('sv-SE');
const isPending = item => vod.library.pending.some(other => vodKey(other) === vodKey(item));

function clock(seconds) {
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds % 60)];
  if (!parts[0]) parts.shift();
  return parts.map((part, index) => index ? String(part).padStart(2, '0') : part).join(':');
}

// Only what identifies a title is stored.
const vodBrief = ({ tmdb_id, media_type, title, poster_path, backdrop_path, release_date, first_air_date, vote_average }) =>
  ({ tmdb_id, media_type, title, poster_path, backdrop_path, release_date, first_air_date, vote_average });

async function changeLibrary(change, body) {
  const saving = vod.saving = api(`/api/vod/library/${change}`, { ...body, item: vodBrief(body.item) });
  try {
    vod.library = await saving;
  } catch (error) {
    vodToast('No se ha podido guardar');
    throw error;
  }
}

// What has just been watched may still be on its way to the server.
async function loadLibrary() {
  await Promise.resolve(vod.saving).catch(() => {});
  return api('/api/vod/library');
}

// `undo` adds a button to the message.
function vodToast(text, undo) {
  const toast = $('vod-toast');
  toast.innerHTML = `<span>${escHtml(text)}</span>${undo ? '<button type="button">Deshacer</button>' : ''}`;
  if (undo) toast.querySelector('button').onclick = () => { toast.classList.remove('visible'); undo(); };
  toast.classList.add('visible');
  clearTimeout(vodToast.timer);
  vodToast.timer = setTimeout(() => toast.classList.remove('visible'), undo ? 7000 : 3500);
}

/* ── Pieces ── */

function vodCard(item) {
  const kind = !vod.query && vod.type !== 'all' && title === null ? '' : item.media_type === 'tv' ? 'Serie' : 'Película';
  return `<a class="vod-card" href="${vodUrl(item)}">
    <img src="${vodImage(item.poster_path, 'w342')}" alt="" width="342" height="513" loading="lazy">
    <span class="vod-card-title">${escHtml(item.title)}</span>
    <span class="vod-card-info"><span>${[kind, vodYear(item)].filter(Boolean).join(', ')}</span>${
      vodScore(item.vote_average) ? `<span class="vod-score">${icon('star')}${vodScore(item.vote_average)}</span>` : ''}</span></a>`;
}

function vodRow(title, cards, extra = '') {
  if (!cards.length) return '';
  return `<section class="vod-section ${extra}"><div class="vod-section-head"><h2>${escHtml(title)}</h2>
    <button class="btn icon-btn" type="button" data-vod-slide="-1" aria-label="Anteriores en ${escHtml(title)}">${icon('chevron-left')}</button>
    <button class="btn icon-btn" type="button" data-vod-slide="1" aria-label="Siguientes en ${escHtml(title)}">${icon('chevron-right')}</button></div>
    <div class="vod-row">${cards.join('')}</div></section>`;
}

function vodProgress(entry) {
  const share = entry?.duration ? Math.min(100, entry.time / entry.duration * 100) : 0;
  return share > 0 ? `<span class="vod-progress"><span style="width:${share.toFixed(1)}%"></span></span>` : '';
}

function vodWhere(entry) {
  const episode = entry.media_type === 'tv' ? `T${entry.season} E${entry.episode}` : '';
  const left = entry.duration && entry.time ? `quedan ${Math.max(1, Math.round((entry.duration - entry.time) / 60))} min` : '';
  if (episode && left) return `${episode}, ${left}`;
  return episode ? `${episode} ${entry.episode_name || ''}`.trim() : left || 'Empezada';
}

function vodContinueCard(entry) {
  return `<div class="vod-continue"><a href="${vodUrl(entry)}?play=1">
    <span class="vod-still">${entry.backdrop_path || entry.poster_path ? `<img src="${vodImage(entry.backdrop_path || entry.poster_path, 'w780')}" alt="" width="780" height="439" loading="lazy">` : ''}
      <span class="vod-play">${icon('play')}</span>${vodProgress(entry)}</span>
    <span class="vod-card-title">${escHtml(entry.title)}</span>
    <span class="vod-card-info">${escHtml(vodWhere(entry))}</span></a>
    <button class="btn icon-btn" type="button" data-vod-remove="${vodKey(entry)}" aria-label="Quitar ${escHtml(entry.title)} de Seguir viendo" title="Quitar">${icon('x')}</button></div>`;
}

function continueList() {
  return Object.values(vod.library.titles)
    .filter(entry => entry.listed && !(entry.available_from > todayIso()))
    .sort((a, b) => b.updated_at - a.updated_at);
}

/* ── Catalogue ── */

async function showVodHome() {
  $('vod-title').hidden = true;
  $('vod-home').hidden = false;
  document.title = 'AceStream TV';
  if (!vod.home) {
    $('vod-list').innerHTML = '<p class="vod-message" role="status">Cargando el catálogo…</p>';
    try {
      [vod.home, vod.library] = await Promise.all([api('/api/vod/home'), loadLibrary()]);
      await importOldHistory();
    } catch (error) {
      vod.home = null;
      $('vod-list').innerHTML = `<div class="empty"><p>No se ha podido cargar el catálogo. ${escHtml(error.message)}</p><button class="btn" type="button" data-vod-retry>Reintentar</button></div>`;
      return;
    }
    refreshVodList();
  } else {
    // Another device may have moved on.
    loadLibrary().then(library => {
      vod.library = library;
      if (vod.type === 'all' && !vod.query) renderVodHome();
    }).catch(() => {});
  }
}

function renderVodFilters() {
  $('vod-list').classList.toggle('searching', Boolean(vod.query));
  const types = [['all', 'Todo'], ['movie', 'Películas'], ['tv', 'Series']];
  $('vod-types').innerHTML = types.map(([id, name]) =>
    `<button class="chip" type="button" data-vod-type="${id}" aria-pressed="${!vod.query && vod.type === id}">${name}</button>`).join('');
  const genres = vod.query || vod.type === 'all' ? [] : vod.home.genres[vod.type];
  $('vod-genres').hidden = !genres.length;
  $('vod-genres').innerHTML = genres.map(genre =>
    `<button class="chip" type="button" data-vod-genre="${genre.id}" aria-pressed="${vod.genre === genre.id}">${escHtml(genre.name)}</button>`).join('');
}

function renderVodHome() {
  if (!vod.home) return;
  renderVodFilters();
  if (vod.query || vod.type !== 'all') return;
  const watching = continueList();
  $('vod-list').innerHTML = [
    vodRow('Seguir viendo', watching.map(vodContinueCard), 'wide'),
    vodRow('Pendientes', vod.library.pending.filter(item => item.poster_path).map(vodCard)),
    ...vod.home.sections.map(section => vodRow(section.title, section.items.map(vodCard)))
  ].join('');
  updateSlides($('vod-list'));
}

// Arrows only where there is something out of sight.
function updateSlides(parent) {
  for (const section of parent.querySelectorAll('.vod-section')) {
    const row = section.querySelector('.vod-row');
    for (const button of section.querySelectorAll('[data-vod-slide]')) button.hidden = row.scrollWidth <= row.clientWidth + 1;
  }
}

// Grid with a search or a section, page by page.
async function loadVodGrid(more = false) {
  const request = ++vod.request;
  const page = more ? vod.page + 1 : 1;
  renderVodFilters();
  if (!more) $('vod-list').innerHTML = '<p class="vod-message" role="status">Buscando…</p>';
  try {
    const url = vod.query
      ? `/api/vod/search?q=${encodeURIComponent(vod.query)}&page=${page}`
      : `/api/vod/browse?type=${vod.type}&page=${page}${vod.genre ? `&genre=${vod.genre}` : ''}`;
    const data = await api(url);
    if (request !== vod.request) return;
    vod.page = page;
    const cards = data.results.filter(item => item.poster_path).map(vodCard).join('');
    if (!more) $('vod-list').innerHTML = `${vod.query ? `<h2 class="vod-results">Resultados de «${escHtml(vod.query)}»</h2>` : ''}<div class="vod-grid"></div><div class="vod-more"></div>`;
    $('vod-list').querySelector('.vod-grid').insertAdjacentHTML('beforeend', cards);
    if (!more && !cards) $('vod-list').innerHTML = `<div class="empty"><p>No hay nada con «${escHtml(vod.query)}». Prueba con el título original.</p></div>`;
    else $('vod-list').querySelector('.vod-more').innerHTML = page < data.pages ? '<button class="btn" type="button" data-vod-more>Ver más</button>' : '';
  } catch (error) {
    if (request !== vod.request) return;
    if (more) vodToast('No se ha podido cargar más');
    else $('vod-list').innerHTML = `<div class="empty"><p>No se ha podido buscar. ${escHtml(error.message)}</p><button class="btn" type="button" data-vod-retry>Reintentar</button></div>`;
  }
}

function refreshVodList() {
  if (!vod.home) { showVodHome(); return; }
  vod.request++;
  if (vod.query || vod.type !== 'all') loadVodGrid();
  else renderVodHome();
}

function searchVod(text) {
  clearTimeout(vodSearchTimer);
  vodSearchTimer = setTimeout(() => {
    if (vod.query === text.trim()) return;
    vod.query = text.trim();
    if (!$('vod-title').hidden) { closeVodTitle(); history.pushState(null, '', '/#vod'); showVodHome(); }
    if (vod.home) refreshVodList();
  }, 300);
}

// v1 kept this list in each browser, one entry per episode.
async function importOldHistory() {
  const name = 'raspberryace:vod-continue:v1';
  let old;
  try { old = JSON.parse(localStorage.getItem(name)) || []; } catch { old = []; }
  // The newest came first.
  const latest = old.filter((item, index) => old.findIndex(other => vodKey(other) === vodKey(item)) === index);
  for (const item of latest.reverse()) {
    if (vodEntry(item)) continue;
    vod.library = await api('/api/vod/library/progress', { item, at: { season: item.season, episode: item.episode, episode_name: (item.episode_label || '').replace(/^\d+\.\s*/, '') } }).catch(() => vod.library);
  }
  try { localStorage.removeItem(name); } catch { /* private mode */ }
}

/* ── Events ── */

vodEl.addEventListener('click', async event => {
  const target = selector => event.target.closest(selector);
  let element;
  if ((element = target('[data-vod-type]'))) {
    Object.assign(vod, { type: element.dataset.vodType, genre: null, query: '' });
    $('search').value = '';
    refreshVodList();
  } else if ((element = target('[data-vod-genre]'))) {
    const genre = Number(element.dataset.vodGenre);
    vod.genre = vod.genre === genre ? null : genre;
    refreshVodList();
  } else if ((element = target('[data-vod-slide]'))) {
    const row = element.closest('.vod-section').querySelector('.vod-row');
    row.scrollBy({ left: Number(element.dataset.vodSlide) * row.clientWidth * .85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  } else if (target('[data-vod-more]')) {
    target('[data-vod-more]').disabled = true;
    loadVodGrid(true);
  } else if (target('[data-vod-retry]')) refreshVodList();
  else if ((element = target('[data-vod-remove]'))) {
    const item = vod.library.titles[element.dataset.vodRemove];
    await changeLibrary('listed', { item, value: false });
    renderVodHome();
    vodToast(`«${item.title}» quitada`, async () => {
      await changeLibrary('listed', { item, value: true });
      renderVodHome();
    });
  } else if ((element = target('a[href^="/vod/"]')) && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.button) {
    event.preventDefault();
    if (!$('vod-home').hidden) vod.scroll = window.scrollY;
    history.pushState({ inside: true }, '', element.getAttribute('href'));
    route();
  }
});
// A missing picture leaves its place empty.
vodEl.addEventListener('error', event => { if (event.target.tagName === 'IMG') event.target.style.visibility = 'hidden'; }, true);
