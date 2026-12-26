const express = require('express');
const { execFile } = require('child_process');
const { createHash } = require('crypto');
const path = require('path');
const fs = require('fs');
const { createSharedState } = require('./shared-state');
const { fetchPlaylist, parsePlaylist } = require('./playlist');
const { buildGuide, CATEGORIES } = require('./channel-guide');
const { createSourceHealth } = require('./source-health');
const { startHlsStream } = require('./hls-stream');
const { createTuner } = require('./tuner');
const { createSignalScan } = require('./signal-scan');
const { createVodLibrary } = require('./vod-library');
const { vodSources } = require('./vod-sources');

const app = express();
const PROXY_HOST = process.env.PROXY_HOST || 'httproxy';
const PROXY_PORT = process.env.PROXY_PORT || '8888';
// Same limit as MAX_CONCURRENT_CHANNELS in httproxy.
const PROXY_SLOTS = Number(process.env.PROXY_SLOTS || 5);
// Links tried at the same time when changing channel.
const RACE_WIDTH = Number(process.env.RACE_WIDTH || 4);
const HLS_DIR = process.env.HLS_DIR || '/tmp/hls';
const DATA_DIR = process.env.DATA_DIR || '/data';
const GUIDE_TTL_MS = 10 * 60 * 1000;
const WEBPLAYER_PORT = Number(process.env.PORT || 8890);
const TMDB_API_BASE_URL = process.env.TMDB_API_BASE_URL || 'https://api.themoviedb.org/3';
const TMDB_IMAGE_BASE_URL = process.env.TMDB_IMAGE_BASE_URL || 'https://image.tmdb.org/t/p';
const TMDB_ACCESS_TOKEN = process.env.TMDB_ACCESS_TOKEN || '';
const TMDB_LANGUAGE = process.env.TMDB_LANGUAGE || 'es-ES';
const TMDB_REGION = process.env.TMDB_REGION || 'ES';
const TMDB_CACHE_TTL_MS = Number(process.env.TMDB_CACHE_TTL_MS || 1000 * 60 * 30);
// The first one is tried first; the others, in order, when it does not have a title.
const VOD_SOURCES = vodSources(process.env.VOD_PROVIDER_BASE_URL, process.env.VOD_FALLBACK_URLS);
const DEFAULT_MATCH_SOURCE = 'https://tiroalpalooffi.org/';
const sharedState = createSharedState(path.join(DATA_DIR, 'shared-state.json'));
const vodLibrary = createVodLibrary(path.join(DATA_DIR, 'vod-library.json'));
let activeMatchScrape;

app.use(express.json());

// HLS output is disposable. Never reuse playlists left by a previous process or
// container run: ffmpeg could otherwise expose old segments as live content.
fs.rmSync(HLS_DIR, { recursive: true, force: true });
fs.mkdirSync(HLS_DIR, { recursive: true });

const tmdbCache = new Map();

const health = createSourceHealth(path.join(DATA_DIR, 'source-health.json'));
const tuner = createTuner({
  health,
  slots: PROXY_SLOTS,
  raceWidth: RACE_WIDTH,
  startStream: (source, handlers) => startHlsStream(source, HLS_DIR, handlers),
  onActivity: () => scan.yieldSlots()
});
const scan = createSignalScan({ tuner, health });

// The lists change a few times a day; the last good copy is kept if they fail.
let playlist = { channels: null, version: null, at: 0, loading: null };
let guideCache = { key: null, channels: [], byId: new Map() };

async function loadPlaylist() {
  if (!playlist.loading) {
    playlist.loading = fetchPlaylist(PROXY_HOST, PROXY_PORT)
      .then(m3u => {
        const channels = parsePlaylist(m3u);
        if (!channels.length) throw new Error('La lista de canales está vacía');
        playlist.channels = channels;
        playlist.version = createHash('sha1').update(m3u).digest('hex').slice(0, 12);
        playlist.at = Date.now();
      })
      .finally(() => { playlist.loading = null; });
  }
  return playlist.loading;
}

async function getGuide() {
  if (!playlist.channels) await loadPlaylist();
  else if (Date.now() - playlist.at > GUIDE_TTL_MS) loadPlaylist().catch(error => console.error('Playlist refresh failed:', error.message));

  const custom = sharedState.snapshot().customChannels;
  const key = `${playlist.version}:${custom.map(channel => channel.contentId).join()}`;
  if (guideCache.key !== key) {
    const channels = buildGuide([...custom.map(customSource), ...playlist.channels]);
    guideCache = { key, channels, byId: new Map(channels.map(channel => [channel.id, channel])) };
    const bySource = new Map(channels.flatMap(channel => channel.sources.map(source => [source.id, channel.id])));
    sharedState.migrateFavorites(favorite => {
      const url = favorite.startsWith('stream:') ? Buffer.from(favorite.slice(7), 'base64').toString('utf8') : favorite;
      return bySource.get(url.match(/[a-f0-9]{40}/i)?.[0].toLowerCase()) || null;
    });
  }
  return guideCache;
}

function customSource({ contentId, expiresAt }) {
  return {
    name: `ID ${contentId.slice(0, 8)}`,
    group: 'Custom',
    contentId,
    expiresAt,
    url: `http://${PROXY_HOST}:${PROXY_PORT}/content_id/${contentId}/stream.ts`
  };
}

app.get('/api/guide', async (req, res) => {
  try {
    const { key, channels } = await getGuide();
    res.set('Cache-Control', 'no-store').json({
      version: key,
      categories: CATEGORIES,
      channels: channels.map(({ sources, ...channel }) => ({ ...channel, sources: sources.length }))
    });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: 'No se pudieron leer las listas de canales' });
  }
});

function sharedSnapshot() {
  const { revision, favorites, hiddenSections, links } = sharedState.snapshot();
  return {
    revision,
    links,
    hiddenSections,
    favorites: favorites.filter(key => key.startsWith('channel:')).map(key => key.slice(8))
  };
}

// Everything that changes while the page is open, in one small poll.
app.get('/api/status', async (req, res) => {
  try {
    const { key, channels, byId } = await getGuide();
    const shared = sharedSnapshot();
    scan.keepFresh(shared.favorites.map(id => byId.get(id)).filter(Boolean));
    const signals = {};
    for (const channel of channels) {
      const signal = health.signal(channel);
      if (signal !== 'unknown') signals[channel.id] = signal;
    }
    res.set('Cache-Control', 'no-store').json({ ...shared, version: key, signals, scan: scan.snapshot() });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

async function findChannel(id, res) {
  const channel = (await getGuide()).byId.get(id);
  if (!channel) res.status(404).json({ error: 'Ese canal ya no está en las listas' });
  return channel;
}

const validClientId = id => typeof id === 'string' && /^[\w-]{8,64}$/.test(id);

app.post('/api/tune', async (req, res) => {
  const { channelId, clientId, reason = 'zap', from = null, sourceId = null, audio = 0, hevc } = req.body || {};
  if (!validClientId(clientId) || !['zap', 'stalled', 'lost', 'switch', 'audio'].includes(reason)
    || !Number.isInteger(audio) || audio < 0 || audio > 31 || (reason === 'audio' && !sourceId)) {
    return res.status(400).json({ error: 'Petición no válida' });
  }
  try {
    const channel = await findChannel(channelId, res);
    if (!channel) return;
    if (sourceId && !channel.sources.some(source => source.id === sourceId)) {
      return res.status(404).json({ error: 'Esa fuente ya no está en las listas' });
    }
    res.status(202).json(tuner.tune({ channel, clientId, reason, from, sourceId, audio, hevc: hevc === true }));
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

app.get('/api/tune/:id', (req, res) => {
  const status = tuner.status(req.params.id);
  if (!status) return res.status(404).json({ error: 'Búsqueda terminada' });
  res.set('Cache-Control', 'no-store').json(status);
});

// The frozen picture came back by itself: stop looking for another.
app.post('/api/tune/:id/cancel', (req, res) => {
  tuner.cancel(req.params.id);
  res.status(204).end();
});

// Also called with sendBeacon when the page is closed.
app.post('/api/release', express.text(), (req, res) => {
  const clientId = typeof req.body === 'string' ? req.body : req.body?.clientId;
  if (validClientId(clientId)) tuner.release(clientId);
  res.status(204).end();
});

app.get('/api/channels/:id/sources', async (req, res) => {
  try {
    const channel = await findChannel(req.params.id, res);
    if (!channel) return;
    res.set('Cache-Control', 'no-store').json(health.rank(channel.sources, { hevc: true }).map(source => ({
      id: source.id,
      name: source.name,
      provider: /\w/.test(source.provider || '') ? source.provider : null,
      height: health.get(source.id)?.height || source.height,
      verified: Boolean(health.get(source.id)?.height),
      state: health.state(source.id)
    })));
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

app.post('/api/scan', async (req, res) => {
  const { label, channelIds } = req.body || {};
  if (typeof label !== 'string' || !Array.isArray(channelIds) || channelIds.length > 2000) {
    return res.status(400).json({ error: 'Petición no válida' });
  }
  try {
    const { byId } = await getGuide();
    res.status(202).json(scan.start(label.slice(0, 60), channelIds.map(id => byId.get(id)).filter(Boolean)));
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});
app.post('/api/scan/cancel', (req, res) => res.json(scan.cancel()));

app.get('/api/shared-state', (req, res) => {
  res.set('Cache-Control', 'no-store').json(sharedSnapshot());
});

function validFavoriteKey(key) {
  return typeof key === 'string' && /^channel:.{1,300}$/.test(key);
}

app.put('/api/favorites', (req, res) => {
  const { key, favorite } = req.body || {};
  if (!validFavoriteKey(key) || typeof favorite !== 'boolean') {
    return res.status(400).json({ error: 'Favorito inválido' });
  }
  sharedState.setFavorite(key, favorite);
  res.json(sharedSnapshot());
});

// A section is a category of the guide ("cine") or a group of "Más canales" ("otros/Musica").
app.put('/api/sections', (req, res) => {
  const { section, hidden } = req.body || {};
  if (typeof section !== 'string' || !/^[^\p{Cc}]{1,100}$/u.test(section) || ['favoritos', 'otros'].includes(section) || typeof hidden !== 'boolean') {
    return res.status(400).json({ error: 'Sección no válida' });
  }
  sharedState.setSectionHidden(section, hidden);
  res.json(sharedSnapshot());
});

app.post('/api/links', (req, res) => {
  try {
    sharedState.addLink(req.body?.name, req.body?.url);
  } catch (error) {
    if (error.code) throw error;
    return res.status(400).json({ error: error.message });
  }
  res.status(201).json(sharedSnapshot());
});

function matchSource() {
  return sharedState.getMatchSource() || DEFAULT_MATCH_SOURCE;
}

app.get('/api/links/settings', (req, res) => {
  res.set('Cache-Control', 'no-store').json({ url: matchSource() });
});

app.put('/api/links/settings', (req, res) => {
  const rawUrl = req.body?.url;
  let url;
  if (typeof rawUrl === 'string' && rawUrl.length <= 4096) {
    try { url = new URL(rawUrl); } catch {}
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return res.status(400).json({ error: 'Introduce una URL HTTP o HTTPS válida y sin credenciales' });
  }
  sharedState.setMatchSource(url.href);
  res.json({ url: matchSource() });
});

app.post('/api/links/matches', async (req, res) => {
  const url = matchSource();
  if (activeMatchScrape && activeMatchScrape.url !== url) {
    // Wait for the previous source to finish before starting another process.
    await activeMatchScrape.result.catch(() => {});
    if (url !== matchSource()) {
      return res.status(409).json({ error: 'La URL ha cambiado. Vuelve a abrir Links.' });
    }
  }
  if (!activeMatchScrape) {
    const result = new Promise((resolve, reject) => {
      const script = fs.existsSync(path.join(__dirname, 'tiroalpalo_scraper.py'))
        ? path.join(__dirname, 'tiroalpalo_scraper.py')
        : path.join(__dirname, '..', 'tiroalpalo_scraper.py');
      execFile('python3', [script, '--', url], { timeout: 90000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(error);
        try {
          const matches = JSON.parse(stdout);
          if (!Array.isArray(matches)) throw new Error('Invalid matches');
          resolve(matches);
        } catch (parseError) {
          reject(parseError);
        }
      });
    }).finally(() => { activeMatchScrape = undefined; });
    activeMatchScrape = { url, result };
  }
  try {
    res.json(await activeMatchScrape.result);
  } catch {
    res.status(502).json({ error: 'No se pudieron cargar los partidos. Revisa la URL en Ajustes o inténtalo de nuevo.' });
  }
});

app.post('/api/custom-channel', (req, res) => {
  const contentId = normalizeAceContentId(String(req.body?.id || '').trim());
  if (!contentId) {
    return res.status(400).json({ error: 'Introduce un content id AceStream válido' });
  }
  sharedState.addCustom(contentId);
  res.json({ channelId: `id-${contentId}` });
});

// Expire persisted records even when no browser is connected.
setInterval(() => {
  try { sharedState.snapshot(); }
  catch (error) { console.error('Shared state cleanup failed:', error); }
}, 1000).unref();

// Express only answers with an error by itself when it is thrown synchronously.
function vodRoute(handler) {
  return async (req, res) => {
    try {
      assertTmdbConfigured();
      res.json(await handler(req));
    } catch (error) {
      if (!error.status) console.error(error);
      res.status(error.status || 502).json({ error: error.message });
    }
  };
}

// TMDb leaves some of the names of the genres in English.
const GENRE_NAMES = {
  'Action & Adventure': 'Acción y aventura', Kids: 'Infantil', News: 'Noticias', Reality: 'Telerrealidad',
  'Sci-Fi & Fantasy': 'Ciencia ficción y fantasía', Soap: 'Telenovela', Talk: 'Entrevistas', 'War & Politics': 'Guerra y política'
};
const genreName = genre => GENRE_NAMES[genre.name] || genre.name;
const listGenres = data => data.genres.map(genre => ({ id: genre.id, name: genreName(genre) }));
// News, reality, soaps and talk shows fill the list of series unless they are asked for.
const DAILY_GENRES = '10763,10764,10766,10767';

const DAY_MS = 24 * 60 * 60 * 1000;
const today = () => new Date().toISOString().slice(0, 10);

app.get('/api/vod/home', vodRoute(async () => {
  const sections = [
    { title: 'Tendencias', path: '/trending/all/week' },
    { title: 'Películas populares', path: '/movie/popular', type: 'movie' },
    { title: 'Series populares', path: '/tv/popular', type: 'tv' },
    { title: 'Películas mejor valoradas', path: '/movie/top_rated', type: 'movie' },
    { title: 'Series mejor valoradas', path: '/tv/top_rated', type: 'tv' }
  ];
  const [movieGenres, tvGenres, ...lists] = await Promise.all([
    tmdbFetch('/genre/movie/list', {}, DAY_MS),
    tmdbFetch('/genre/tv/list', {}, DAY_MS),
    // Two pages, because what is already in a row above is left out.
    ...sections.map(({ path, type }) => Promise.all([1, 2].map(page =>
      tmdbFetch(path, { page, ...(type === 'movie' && { region: TMDB_REGION }) }))))
  ]);
  const seen = new Set();
  return {
    genres: { movie: listGenres(movieGenres), tv: listGenres(tvGenres) },
    sections: sections.map(({ title }, index) => {
      const items = normalizeMediaList(lists[index].flatMap(page => page.results))
        .filter(item => item.poster_path && !seen.has(`${item.media_type}:${item.tmdb_id}`))
        .filter((item, position, all) => all.findIndex(other => other.tmdb_id === item.tmdb_id && other.media_type === item.media_type) === position)
        .slice(0, 20);
      items.forEach(item => seen.add(`${item.media_type}:${item.tmdb_id}`));
      return { title, items };
    })
  };
}));

function vodPage(req) {
  // TMDb does not go past page 500.
  return Math.min(500, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
}

app.get('/api/vod/browse', vodRoute(async req => {
  const type = req.query.type === 'tv' ? 'tv' : 'movie';
  const genre = /^\d+$/.test(req.query.genre || '') ? req.query.genre : null;
  const data = await tmdbFetch(`/discover/${type}`, {
    page: vodPage(req), with_genres: genre, sort_by: 'popularity.desc', 'vote_count.gte': genre ? 50 : 200,
    without_genres: type === 'tv' && !genre ? DAILY_GENRES : null,
    [type === 'tv' ? 'first_air_date.lte' : 'release_date.lte']: today()
  });
  return { results: normalizeMediaList(data.results).filter(item => item.poster_path), page: data.page, pages: Math.min(500, data.total_pages) };
}));

app.get('/api/vod/search', vodRoute(async req => {
  const query = String(req.query.q || '').trim();
  if (!query) return { results: [], page: 1, pages: 1 };
  const data = await tmdbFetch('/search/multi', { query, page: vodPage(req), include_adult: false }, 1000 * 60 * 10);
  return { results: normalizeMediaList(data.results), page: data.page, pages: data.total_pages };
}));

app.get('/api/vod/library', (req, res) => res.json(vodLibrary.snapshot()));

app.post('/api/vod/library/:change', (req, res) => {
  const { item, at, next, season, episodes, value } = req.body || {};
  const changes = {
    progress: () => vodLibrary.progress(item, at),
    complete: () => vodLibrary.complete(item, at, next),
    watched: () => vodLibrary.setWatched(item, season, episodes, Boolean(value)),
    listed: () => vodLibrary.setListed(item, value),
    pending: () => vodLibrary.setPending(item, value)
  };
  const change = Object.hasOwn(changes, req.params.change) && changes[req.params.change];
  if (!change) return res.status(404).json({ error: 'Cambio desconocido' });
  try { res.json(change()); }
  catch (error) { res.status(400).json({ error: error.message }); }
});

function vodId(value) {
  const id = Number(value);
  if (Number.isInteger(id) && id > 0) return id;
  throw Object.assign(new Error('Título no válido'), { status: 400 });
}

app.get('/api/vod/tv/:id/season/:season', vodRoute(async req => normalizeTvSeason(
  await tmdbFetch(`/tv/${vodId(req.params.id)}/season/${vodId(req.params.season)}`, {}, DAY_MS / 4))));

app.get('/api/vod/:mediaType/:id/sources', (req, res) => {
  const mediaType = req.params.mediaType === 'tv' ? 'tv' : 'movie';
  try {
    const selection = { mediaType, id: vodId(req.params.id), time: Number(req.query.t) || 0 };
    if (mediaType === 'tv') Object.assign(selection, { season: vodId(req.query.season), episode: vodId(req.query.episode) });
    res.json({ sources: VOD_SOURCES.map(source => ({ id: source.id, url: source.url(selection) })) });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.get('/api/vod/:mediaType/:id', vodRoute(async req => {
  const mediaType = req.params.mediaType === 'tv' ? 'tv' : 'movie';
  return normalizeMediaDetail(await tmdbFetch(`/${mediaType}/${vodId(req.params.id)}`, { append_to_response: 'recommendations' }, DAY_MS / 4), mediaType);
}));

app.get('/live/:token/:file', (req, res) => {
  const { token, file } = req.params;
  if (!/^(?:index\.m3u8|seg\d+\.ts)$/.test(file)) return res.status(404).end();
  const clientId = validClientId(req.query.client) ? req.query.client : null;
  const dir = tuner.touch(token, clientId);
  if (!dir) return res.status(404).end();
  sendLiveFile(res, path.join(dir, file));
});

app.get('/vod/:mediaType/:id', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/vendor/hls.js', (req, res) => {
  res.set('Cache-Control', 'public, max-age=86400').sendFile(require.resolve('hls.js/dist/hls.min.js'));
});
app.use(express.static(path.join(__dirname, 'public')));
// TV apps built by tv-apps/build.sh, to install them from the television itself.
app.use('/apps', express.static(path.join(__dirname, 'apps')));

function sendLiveFile(res, filePath) {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    Pragma: 'no-cache',
    Expires: '0',
    'Surrogate-Control': 'no-store'
  });
  res.sendFile(filePath, error => {
    // A segment may be rotated out between the playlist and this request.
    if (error && !res.headersSent) res.status(404).end();
  });
}

function assertTmdbConfigured() {
  if (!TMDB_ACCESS_TOKEN) {
    const err = new Error('Falta TMDB_ACCESS_TOKEN en el servicio webplayer');
    err.status = 503;
    throw err;
  }
}

async function tmdbFetch(pathname, params = {}, ttl = TMDB_CACHE_TTL_MS) {
  const url = new URL(`${TMDB_API_BASE_URL}${pathname}`);
  url.searchParams.set('language', TMDB_LANGUAGE);
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }

  const cacheKey = url.toString();
  const cached = tmdbCache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < ttl) return cached.data;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${TMDB_ACCESS_TOKEN}`,
      accept: 'application/json'
    }
  });

  if (!res.ok) {
    const err = new Error(`TMDb error ${res.status}: ${await res.text()}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  tmdbCache.set(cacheKey, { createdAt: Date.now(), data });
  if (tmdbCache.size > 400) tmdbCache.delete(tmdbCache.keys().next().value);
  return data;
}

function normalizeMediaList(items) {
  return (items || [])
    .map(normalizeMediaSummary)
    .filter(item => item && (item.media_type === 'movie' || item.media_type === 'tv'));
}

function normalizeMediaSummary(item) {
  const mediaType = item.media_type || (item.title ? 'movie' : 'tv');
  if (mediaType !== 'movie' && mediaType !== 'tv') return null;

  return {
    tmdb_id: item.id,
    media_type: mediaType,
    title: item.title || item.name || 'Sin título',
    original_title: item.original_title || item.original_name || null,
    overview: item.overview || '',
    poster_path: item.poster_path || null,
    backdrop_path: item.backdrop_path || null,
    release_date: item.release_date || null,
    first_air_date: item.first_air_date || null,
    vote_average: item.vote_average || 0,
    vote_count: item.vote_count || 0,
    popularity: item.popularity || 0
  };
}

function normalizeMediaDetail(item, mediaType) {
  const summary = normalizeMediaSummary({ ...item, media_type: mediaType });
  return {
    ...summary,
    runtime: item.runtime || null,
    number_of_seasons: item.number_of_seasons || null,
    seasons: (item.seasons || []).filter(season => season.season_number > 0).map(season => ({
      season_number: season.season_number,
      episode_count: season.episode_count
    })),
    genres: (item.genres || []).map(genreName),
    recommendations: normalizeMediaList(item.recommendations?.results).filter(other => other.poster_path)
  };
}

function normalizeTvSeason(item) {
  return {
    id: item.id,
    name: item.name,
    season_number: item.season_number,
    overview: item.overview || '',
    poster_path: item.poster_path || null,
    episodes: (item.episodes || []).map(episode => ({
      id: episode.id,
      name: episode.name,
      overview: episode.overview || '',
      episode_number: episode.episode_number,
      season_number: episode.season_number,
      still_path: episode.still_path || null,
      air_date: episode.air_date || null,
      runtime: episode.runtime || null,
      vote_average: episode.vote_average || 0
    }))
  };
}

function normalizeAceContentId(input) {
  if (!input) return null;

  let candidate = input;
  try {
    const parsed = new URL(input);
    if (parsed.protocol === 'acestream:') {
      candidate = parsed.hostname || parsed.pathname.replace(/^\/+/, '');
    } else if (parsed.searchParams.has('id')) {
      candidate = parsed.searchParams.get('id');
    } else if (parsed.searchParams.has('infohash')) {
      candidate = parsed.searchParams.get('infohash');
    } else {
      const match = parsed.pathname.match(/\/(?:content_id|pid|infohash)\/([^/]+)/);
      if (match) candidate = match[1];
    }
  } catch {
    candidate = input.replace(/^acestream:\/\//i, '');
  }

  candidate = String(candidate).trim();
  return /^[a-fA-F0-9]{40}$/.test(candidate) ? candidate.toLowerCase() : null;
}

// Leave no ffmpeg behind and keep what was learned about each link.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    scan.stop();
    tuner.stop();
    health.save();
    setTimeout(() => process.exit(0), 300);
  });
}

app.listen(WEBPLAYER_PORT, () => console.log(`Webplayer on :${WEBPLAYER_PORT}`));
