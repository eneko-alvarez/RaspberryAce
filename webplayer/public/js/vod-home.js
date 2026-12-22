// VOD catalogue: same code as v1, only moved out of app.js.
let vodLoaded = false;
let vodHomeSections = [];
let vodSearchTimer = null;
const VOD_CONTINUE_KEY = 'raspberryace:vod-continue:v1';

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
