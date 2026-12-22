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
const VOD_PROVIDER_BASE_URL = process.env.VOD_PROVIDER_BASE_URL || 'https://api.eneko.com';
const VOD_PROVIDER_TOKEN = process.env.VOD_PROVIDER_TOKEN || '';
const DEFAULT_MATCH_SOURCE = 'https://tiroalpalooffi.org/';
const sharedState = createSharedState(path.join(DATA_DIR, 'shared-state.json'));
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

app.get('/api/vod/home', async (req, res) => {
  try {
    assertTmdbConfigured();
    const sections = [
      { key: 'trending_today', title: 'Tendencias de hoy', path: '/trending/all/day' },
      { key: 'trending_week', title: 'Tendencias de la semana', path: '/trending/all/week' },
      { key: 'popular_movies', title: 'Películas populares', path: '/movie/popular', params: { region: TMDB_REGION } },
      { key: 'popular_tv', title: 'Series populares', path: '/tv/popular' },
      { key: 'top_rated_movies', title: 'Mejor valoradas', path: '/movie/top_rated', params: { region: TMDB_REGION } },
      { key: 'action_movies', title: 'Acción', path: '/discover/movie', params: { with_genres: 28, sort_by: 'popularity.desc', region: TMDB_REGION } },
      { key: 'comedy_movies', title: 'Comedia', path: '/discover/movie', params: { with_genres: 35, sort_by: 'popularity.desc', region: TMDB_REGION } },
      { key: 'documentaries', title: 'Documentales', path: '/discover/movie', params: { with_genres: 99, sort_by: 'popularity.desc', region: TMDB_REGION } },
    ];

    const payload = await Promise.all(sections.map(async section => {
      const data = await tmdbFetch(section.path, section.params);
      return {
        key: section.key,
        title: section.title,
        items: normalizeMediaList(data.results).slice(0, 20)
      };
    }));

    res.json({
      sections: payload,
      imageBaseUrl: TMDB_IMAGE_BASE_URL,
      attribution: 'Metadata and images from TMDb.'
    });
  } catch (e) {
    console.error(e);
    res.status(e.status || 502).json({ error: e.message });
  }
});

app.get('/api/vod/search', async (req, res) => {
  try {
    assertTmdbConfigured();
    const query = String(req.query.q || '').trim();
    if (!query) return res.json({ results: [] });

    const data = await tmdbFetch('/search/multi', {
      query,
      page: req.query.page || 1,
      include_adult: false
    }, 1000 * 60 * 10);

    res.json({ results: normalizeMediaList(data.results).slice(0, 40) });
  } catch (e) {
    console.error(e);
    res.status(e.status || 502).json({ error: e.message });
  }
});

app.get('/api/vod/tv/:id/season/:seasonNumber', async (req, res) => {
  try {
    assertTmdbConfigured();
    const id = Number(req.params.id);
    const seasonNumber = Number(req.params.seasonNumber);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(seasonNumber) || seasonNumber <= 0) {
      return res.status(400).json({ error: 'Temporada inválida' });
    }

    const data = await tmdbFetch(`/tv/${id}/season/${seasonNumber}`, {}, 1000 * 60 * 60 * 24);
    res.json(normalizeTvSeason(data));
  } catch (e) {
    console.error(e);
    res.status(e.status || 502).json({ error: e.message });
  }
});

app.get('/api/vod/:mediaType/:id/playback', async (req, res) => {
  try {
    assertTmdbConfigured();
    const mediaType = req.params.mediaType === 'tv' ? 'tv' : 'movie';
    const id = Number(req.params.id);
    const season = req.query.season ? Number(req.query.season) : null;
    const episode = req.query.episode ? Number(req.query.episode) : null;

    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'TMDb id inválido' });
    if (mediaType === 'tv' && (!Number.isInteger(season) || !Number.isInteger(episode))) {
      return res.status(400).json({ error: 'Las series requieren season y episode' });
    }

    const data = await tmdbFetch(`/${mediaType}/${id}`, {
      append_to_response: 'external_ids'
    }, 1000 * 60 * 60 * 24);

    const item = normalizeMediaDetail(data, mediaType);
    res.json(getLicensedPlaybackOptions(item, { season, episode }));
  } catch (e) {
    console.error(e);
    res.status(e.status || 502).json({ error: e.message });
  }
});

app.get('/api/vod/:mediaType/:id', async (req, res) => {
  try {
    assertTmdbConfigured();
    const mediaType = req.params.mediaType === 'tv' ? 'tv' : 'movie';
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'TMDb id inválido' });

    const data = await tmdbFetch(`/${mediaType}/${id}`, {
      append_to_response: 'external_ids,recommendations,similar'
    }, 1000 * 60 * 60 * 24);

    const detail = normalizeMediaDetail(data, mediaType);
    res.json(detail);
  } catch (e) {
    console.error(e);
    res.status(e.status || 502).json({ error: e.message });
  }
});

app.get('/live/:token/:file', (req, res) => {
  const { token, file } = req.params;
  if (!/^(?:index\.m3u8|seg\d+\.ts)$/.test(file)) return res.status(404).end();
  const clientId = validClientId(req.query.client) ? req.query.client : null;
  const dir = tuner.touch(token, clientId);
  if (!dir) return res.status(404).end();
  sendLiveFile(res, path.join(dir, file));
});

app.get('/vod/:mediaType/:id', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'vod-detail.html'));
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
    imdb_id: item.external_ids?.imdb_id || item.imdb_id || null,
    runtime: item.runtime || null,
    number_of_seasons: item.number_of_seasons || null,
    number_of_episodes: item.number_of_episodes || null,
    seasons: (item.seasons || []).filter(season => season.season_number > 0).map(season => ({
      id: season.id,
      name: season.name,
      season_number: season.season_number,
      episode_count: season.episode_count,
      poster_path: season.poster_path || null
    })),
    genres: item.genres || [],
    recommendations: normalizeMediaList(item.recommendations?.results).slice(0, 16),
    similar: normalizeMediaList(item.similar?.results).slice(0, 16)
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

function getLicensedPlaybackOptions(item, selection = {}) {
  const embedUrl = vodEmbedUrl(item, selection);
  return {
    configured: Boolean(VOD_PROVIDER_BASE_URL),
    request: buildPlaybackRequest(item, selection),
    providers: embedUrl ? [{
      id: 'vod-api',
      name: 'Volver a cargar',
      type: 'embed',
      url: embedUrl,
      embed_url: embedUrl,
      stream_url: null
    }] : [],
    message: embedUrl
      ? ''
      : 'No se pudo obetener el contenido.'
  };
}

function buildPlaybackRequest(item, selection = {}) {
  const request = {
    media_type: item.media_type,
    tmdb_id: item.tmdb_id,
    imdb_id: item.imdb_id || null
  };

  if (item.media_type === 'tv') {
    request.season = selection.season || null;
    request.episode = selection.episode || null;
  }

  return request;
}

function vodProviderUrl(pathname) {
  const base = new URL(VOD_PROVIDER_BASE_URL);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return new URL(pathname, base);
}

function vodEmbedUrl(item, selection = {}) {
  if (!VOD_PROVIDER_BASE_URL) return null;
  const id = item.tmdb_id || item.imdb_id;
  if (!id) return null;

  if (item.media_type === 'tv') {
    if (!selection.season || !selection.episode) return null;
    return vodProviderUrl(`embed/tv/${encodeURIComponent(id)}/${encodeURIComponent(selection.season)}/${encodeURIComponent(selection.episode)}`).toString();
  }

  return vodProviderUrl(`embed/movie/${encodeURIComponent(id)}`).toString();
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
