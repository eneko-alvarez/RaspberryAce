// VOD: the page of a film or series, its episodes and its player.
//
// The video is a page of another site inside a frame. Some tell us what happens in it:
// that they do not have the title, or the minute being watched. The rest tell nothing.
const SILENT_SAVE_S = 60; // without news from the player, this long means it is being watched
const DONE_SHARE = .93;   // the credits
const SAVE_EVERY_MS = 20000;
const NEXT_IN_S = 10;
const QUIET_MS = 6000;    // a player that has the title usually says something before this

let title = null;    // film or series on the page
let season = null;   // season on the list: { season_number, episodes }
let session = null;  // what is being played
const seasonCache = new Map();

function loadSeason(id, number) {
  const key = `${id}:${number}`;
  if (!seasonCache.has(key)) {
    seasonCache.set(key, api(`/api/vod/tv/${id}/season/${number}`).catch(error => { seasonCache.delete(key); throw error; }));
  }
  return seasonCache.get(key);
}

const isAired = episode => Boolean(episode.air_date) && episode.air_date <= todayIso();
const isWatched = (seasonNumber, episode) => Boolean(vodEntry(title)?.watched?.[seasonNumber]?.includes(episode));
const longDate = date => new Date(`${date}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });

/* ── The page ── */

async function showVodTitle(type, id, play) {
  closeVodTitle();
  $('vod-home').hidden = true;
  $('vod-title').hidden = false;
  $('vod-title').className = '';
  $('vod-about').innerHTML = '<p class="vod-message" role="status">Cargando…</p>';
  $('vod-episodes').hidden = true;
  $('vod-related').innerHTML = '';
  const request = showVodTitle.request = (showVodTitle.request || 0) + 1;
  try {
    const [detail, library] = await Promise.all([api(`/api/vod/${type}/${id}`), api('/api/vod/library')]);
    if (request !== showVodTitle.request || $('vod-title').hidden) return;
    title = detail;
    vod.library = library;
  } catch (error) {
    if (request === showVodTitle.request) $('vod-about').innerHTML = `<div class="empty"><p>No se ha podido abrir. ${escHtml(error.message)}</p><a class="btn" href="/#vod" data-mode="vod">Ir al catálogo</a></div>`;
    return;
  }
  document.title = `${title.title}, AceStream TV`;
  renderAbout();
  $('vod-related').innerHTML = vodRow('Más como esto', title.recommendations.map(vodCard));
  updateSlides($('vod-related'));
  const start = whereToStart();
  if (title.media_type === 'tv' && title.seasons.length) await showSeason(start.season);
  if (play && !start.soon && title && request === showVodTitle.request) playVod(start);
}

// Where it was left, or the beginning.
function whereToStart() {
  const entry = vodEntry(title);
  if (title.media_type === 'movie') return { time: entry?.time || 0, started: Boolean(entry?.time) };
  if (entry?.episode && !entry.finished) {
    const soon = entry.available_from > todayIso() ? entry.available_from : null;
    return { season: entry.season, episode: entry.episode, time: entry.time, started: true, soon };
  }
  // Never played here, but with episodes marked: the first one that is not.
  if (entry && !entry.finished) {
    for (const { season_number: number, episode_count: count } of title.seasons) {
      for (let episode = 1; episode <= count; episode++) if (!isWatched(number, episode)) return { season: number, episode, time: 0 };
    }
  }
  return { season: title.seasons[0]?.season_number, episode: 1, time: 0 };
}

function renderAbout() {
  const start = whereToStart();
  const tv = title.media_type === 'tv';
  const at = start.time ? ` en ${clock(start.time)}` : '';
  const label = tv ? `${start.started ? 'Seguir' : 'Ver'} T${start.season} E${start.episode}${at}` : start.started ? `Seguir${at}` : 'Ver película';
  const facts = [
    tv ? 'Serie' : 'Película', vodYear(title), title.genres.slice(0, 3).join(', '),
    title.runtime && `${title.runtime} min`,
    title.number_of_seasons && `${title.number_of_seasons} ${title.number_of_seasons === 1 ? 'temporada' : 'temporadas'}`
  ].filter(Boolean);
  const pending = isPending(title);
  const playable = (!tv || title.seasons.length > 0) && !start.soon;
  $('vod-about').innerHTML = `${title.backdrop_path ? `<img class="vod-backdrop" src="${vodImage(title.backdrop_path, 'w1280')}" alt="">` : ''}
    <div class="vod-about-text">
      <button class="btn vod-back" type="button" data-vod-back>${icon('chevron-left')}Volver</button>
      <h2>${escHtml(title.title)}</h2>
      <p class="vod-facts">${facts.map(fact => `<span>${escHtml(fact)}</span>`).join('')}${vodScore(title.vote_average) ? `<span class="vod-score">${icon('star')}${vodScore(title.vote_average)}</span>` : ''}</p>
      ${title.overview ? `<button class="vod-overview" type="button" aria-expanded="false" data-vod-overview><span>${escHtml(title.overview)}</span></button>` : ''}
      <div class="vod-actions">
        ${playable ? `<button class="btn primary" type="button" data-vod-start>${icon('play')}${escHtml(label)}</button>` : ''}
        ${start.time ? '<button class="btn" type="button" data-vod-restart>Desde el principio</button>' : ''}
        <button class="btn" type="button" data-vod-pending aria-pressed="${pending}">${icon('bookmark')}${pending ? 'En pendientes' : 'Añadir a pendientes'}</button>
      </div>
      ${start.soon ? `<p class="muted">Estás al día. El siguiente se estrena el ${longDate(start.soon)}.</p>` : playable ? '' : '<p class="muted">Todavía no hay episodios.</p>'}
      ${title.release_date > todayIso() ? `<p class="muted">Se estrena el ${longDate(title.release_date)}.</p>` : ''}
      ${!tv && vodEntry(title)?.finished ? '<p class="muted">Ya la has visto.</p>' : ''}
    </div>`;
}

async function showSeason(number) {
  $('vod-episodes').hidden = false;
  $('vod-seasons').innerHTML = title.seasons.map(item =>
    `<button class="chip" type="button" data-vod-season="${item.season_number}" aria-pressed="${item.season_number === number}">${title.seasons.length > 6 ? `T${item.season_number}` : `Temporada ${item.season_number}`}</button>`).join('');
  if (season?.season_number !== number) $('vod-episode-list').innerHTML = '<li class="vod-message" role="status">Cargando episodios…</li>';
  const id = title.tmdb_id;
  const request = showSeason.request = (showSeason.request || 0) + 1;
  try {
    const loaded = await loadSeason(id, number);
    if (request !== showSeason.request || title?.tmdb_id !== id) return;
    season = loaded;
    renderEpisodes();
  } catch (error) {
    if (request === showSeason.request) $('vod-episode-list').innerHTML = `<li class="empty"><p>No se han podido cargar los episodios.</p><button class="btn" type="button" data-vod-season="${number}">Reintentar</button></li>`;
  }
}

function renderEpisodes() {
  if (!season) return;
  const entry = vodEntry(title);
  const aired = season.episodes.filter(isAired);
  const allWatched = aired.length > 0 && aired.every(episode => isWatched(season.season_number, episode.episode_number));
  $('vod-season-watched').hidden = !aired.length;
  $('vod-season-watched').setAttribute('aria-pressed', allWatched);
  $('vod-season-watched').lastElementChild.textContent = allWatched ? 'Temporada vista' : 'Marcar temporada';
  $('vod-episode-list').innerHTML = season.episodes.map(episode => {
    const number = episode.episode_number;
    const playing = session && session.season === season.season_number && session.episode === number;
    const here = entry && entry.season === season.season_number && entry.episode === number ? entry : null;
    const watched = isWatched(season.season_number, number);
    const soon = !isAired(episode);
    const info = soon ? (episode.air_date ? `Se estrena el ${longDate(episode.air_date)}` : 'Sin fecha de estreno')
      : [episode.runtime && `${episode.runtime} min`, here?.time && `vas por ${clock(here.time)}`].filter(Boolean).join(', ');
    return `<li class="vod-episode${playing ? ' playing' : ''}${watched ? ' watched' : ''}${soon ? ' soon' : ''}">
      <button class="vod-episode-play" type="button" data-vod-episode="${number}"${soon ? ' disabled' : ''}${playing ? ' aria-current="true"' : ''}>
        <span class="vod-still">${episode.still_path ? `<img src="${vodImage(episode.still_path, 'w300')}" alt="" width="300" height="169" loading="lazy">` : ''}${here && !playing ? vodProgress(here) : ''}</span>
        <span class="vod-episode-text"><span class="vod-episode-name"><span class="vod-episode-number">${number}</span>${escHtml(episode.name || `Episodio ${number}`)}</span>
          <span class="vod-card-info">${escHtml(playing ? 'Viendo' : info)}</span>
          ${episode.overview ? `<span class="vod-episode-overview">${escHtml(episode.overview)}</span>` : ''}</span></button>
      ${soon ? '' : `<button class="vod-check" type="button" data-vod-watched="${number}" aria-pressed="${watched}" aria-label="Episodio ${number} visto" title="${watched ? 'Visto' : 'Marcar como visto'}">${icon('check')}</button>`}</li>`;
  }).join('') || '<li class="vod-message">Todavía no hay episodios.</li>';
}

/* ── Playing ── */

async function findEpisode(seasonNumber, episodeNumber) {
  return (await loadSeason(title.tmdb_id, seasonNumber)).episodes.find(episode => episode.episode_number === episodeNumber);
}

// The next one, also across seasons. null when there are no more.
async function episodeAfter(seasonNumber, episodeNumber) {
  const { episodes } = await loadSeason(title.tmdb_id, seasonNumber);
  let found = episodes.find(episode => episode.episode_number > episodeNumber);
  let number = seasonNumber;
  if (!found) {
    const following = title.seasons.find(item => item.season_number > seasonNumber && item.episode_count);
    if (!following) return null;
    number = following.season_number;
    found = (await loadSeason(title.tmdb_id, number)).episodes[0];
  }
  return found ? { season: number, episode: found.episode_number, episode_name: found.name, air_date: found.air_date, aired: isAired(found) } : null;
}

async function playVod({ season: seasonNumber = null, episode = null, time = 0 }) {
  endSession();
  const current = session = {
    season: seasonNumber, episode, name: '', runtime: title.runtime, time, duration: 0,
    next: null, sources: [], first: null, tried: new Set(), source: null, saved: 0, open: 0, reported: false, completed: false
  };
  $('vod-title').className = `playing ${title.media_type}`;
  $('vod-stage').hidden = false;
  $('vod-none').hidden = true;
  $('vod-next').hidden = true;
  renderNow();
  renderEpisodes();
  window.scrollTo(0, 0);
  try {
    if (seasonNumber !== null) {
      const [found, next] = await Promise.all([findEpisode(seasonNumber, episode), episodeAfter(seasonNumber, episode)]);
      if (session !== current) return;
      Object.assign(current, { name: found?.name || '', runtime: found?.runtime, next });
      if (season?.season_number !== seasonNumber) await showSeason(seasonNumber);
    }
    await loadSources(current);
  } catch (error) {
    if (session === current) showNone('No se ha podido abrir', error.message);
    return;
  }
  if (session !== current) return;
  document.querySelector('.vod-episode.playing')?.scrollIntoView({ block: 'nearest' });
  // What worked for this title last time goes first; otherwise, the usual order.
  const last = vodEntry(title)?.source;
  startSource(current.sources.find(source => source.id === last) || current.sources[0]);
}

async function loadSources(current) {
  const at = new URLSearchParams({ t: Math.floor(current.time) });
  if (current.season !== null) { at.set('season', current.season); at.set('episode', current.episode); }
  current.sources = (await api(`/api/vod/${title.media_type}/${title.tmdb_id}/sources?${at}`)).sources;
}

function startSource(source) {
  if (!source) { showNone('No disponible', 'No hay ninguna fuente configurada.'); return; }
  Object.assign(session, { source, reported: false, open: 0 });
  $('vod-none').hidden = true;
  $('vod-frame').innerHTML = '';
  const frame = document.createElement('iframe');
  frame.title = `${title.title}, reproductor de ${source.id}`;
  frame.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
  frame.allowFullscreen = true;
  frame.src = source.url;
  session.frame = frame;
  session.heard = false;
  $('vod-bad').classList.remove('hint');
  // Not a reason to leave it, with a slow connection it may be fine: only a hint.
  frame.onload = () => setTimeout(() => $('vod-bad').classList.toggle('hint', session?.frame === frame && !session.heard), QUIET_MS);
  $('vod-frame').append(frame);
  renderNow();
}

// From the minute being watched, which may not be the one it began at.
async function changeSource(id) {
  const current = session;
  await loadSources(current).catch(() => {});
  if (session === current) startSource(current.sources.find(source => source.id === id));
}

// This source does not have it, or somebody says it cannot be seen.
function skipSource(byItself) {
  if (!session?.source) return;
  const failed = session.source;
  session.tried.add(failed.id);
  const next = session.sources.find(source => !session.tried.has(source.id));
  if (!next) {
    showNone('No disponible', session.sources.length > 1 ? `Ninguna de las ${session.sources.length} fuentes lo tiene ahora mismo.` : 'La fuente no lo tiene ahora mismo.');
    return;
  }
  vodToast(byItself ? `${failed.id} no lo tiene. Probando ${next.id}…` : `Probando ${next.id}…`);
  changeSource(next.id);
}

function showNone(heading, text) {
  $('vod-frame').innerHTML = '';
  if (session) session.frame = null;
  $('vod-none-title').textContent = heading;
  $('vod-none-text').textContent = text;
  $('vod-none').hidden = false;
  $('vod-toast').classList.remove('visible');
  renderNow();
}

function renderNow() {
  if (!session) return;
  const tv = session.season !== null;
  $('vod-now-title').textContent = title.title;
  $('vod-now-info').textContent = tv ? `T${session.season} E${session.episode} ${session.name}`.trim() : [vodYear(title), title.runtime && `${title.runtime} min`].filter(Boolean).join(', ');
  $('vod-next-btn').hidden = !session.next?.aired;
  $('vod-sources').innerHTML = session.sources.length > 1 ? session.sources.map(source =>
    `<button class="chip" type="button" data-vod-source="${escHtml(source.id)}" aria-pressed="${session.source === source && Boolean(session.frame)}">${escHtml(source.id)}</button>`).join('') : '';
  $('vod-bad').hidden = !session.frame;
}

/* ── Remembering ── */

const sessionAt = () => ({
  season: session.season, episode: session.episode, episode_name: session.name,
  time: session.time, duration: session.duration, source: session.source?.id
});

async function saveProgress(force) {
  if (!session || session.completed || (!force && Date.now() - session.saved < SAVE_EVERY_MS)) return;
  session.saved = Date.now();
  await changeLibrary('progress', { item: title, at: sessionAt() }).catch(() => {});
}

async function completeSession() {
  if (!session || session.completed) return;
  session.completed = true;
  await changeLibrary('complete', { item: title, at: sessionAt(), next: session.next?.air_date ? session.next : null }).catch(() => {});
  renderEpisodes();
}

function reportTime(time, duration) {
  // An advert also has a length, but a short one.
  if (!(duration > 120) || !(time >= 0)) return;
  Object.assign(session, { reported: true, time, duration });
  if (time / duration >= DONE_SHARE) completeSession();
  else if (time > 5) saveProgress();
}

window.addEventListener('message', event => {
  if (!session?.frame || event.source !== session.frame.contentWindow) return;
  session.heard = true;
  $('vod-bad').classList.remove('hint');
  let message = event.data;
  if (typeof message === 'string') { try { message = JSON.parse(message); } catch { return; } }
  const data = message?.data;
  if (message?.type === 'MEDIA_NOT_FOUND') skipSource(true);
  else if (message?.type === 'PLAYER_EVENT' && data) {
    if (data.event === 'error') { if (!session.reported) skipSource(true); return; }
    if (Number(data.season) && Number(data.episode) && session.season !== null &&
      (Number(data.season) !== session.season || Number(data.episode) !== session.episode)) {
      followEpisode(Number(data.season), Number(data.episode));
      return;
    }
    reportTime(Number(data.currentTime), Number(data.duration));
    if (data.event === 'pause') saveProgress(true);
    if (data.event === 'ended') completeSession().then(offerNext);
  } else if (message?.type === 'MEDIA_DATA' && data) {
    const saved = data[title.tmdb_id];
    const progress = session.season === null ? saved?.progress : saved?.show_progress?.[`s${session.season}e${session.episode}`]?.progress;
    if (!progress) return;
    // The first one may be what the player remembered from another day.
    if (session.first === null) session.first = progress.watched;
    else if (progress.watched !== session.first) reportTime(Number(progress.watched), Number(progress.duration));
  }
});

// The player went on to another episode by itself.
async function followEpisode(seasonNumber, episode) {
  const current = session;
  if (current.following) return;
  current.following = true;
  clearInterval(offerNext.timer);
  $('vod-next').hidden = true;
  if (current.next?.season === seasonNumber && current.next.episode === episode) await completeSession();
  const [found, next] = await Promise.all([findEpisode(seasonNumber, episode), episodeAfter(seasonNumber, episode)]).catch(() => []);
  if (session !== current) return;
  Object.assign(session, { season: seasonNumber, episode, name: found?.name || '', runtime: found?.runtime, next, time: 0, duration: 0, completed: false, saved: 0, first: null, following: false, tried: new Set() });
  await loadSources(session).catch(() => {});
  session.source = session.sources.find(source => source.id === session.source.id) || session.source;
  renderNow();
  await showSeason(seasonNumber);
}

function offerNext() {
  clearInterval(offerNext.timer);
  if (!session?.next?.aired) return;
  const { next } = session;
  const current = session;
  let left = NEXT_IN_S;
  const tick = () => {
    if (session !== current || current.episode === next.episode && current.season === next.season) { clearInterval(offerNext.timer); return; }
    $('vod-next-text').textContent = `Siguiente en ${left} s: T${next.season} E${next.episode} ${next.episode_name || ''}`.trim();
    // Some players go on by themselves: give them a moment before showing this.
    $('vod-next').hidden = left > NEXT_IN_S - 3;
    if (left-- <= 0) { clearInterval(offerNext.timer); playVod(next); }
  };
  offerNext.timer = setInterval(tick, 1000);
}

// Players that tell nothing: only the time the page has been open is known.
setInterval(() => {
  if (!session?.frame || session.reported || session.completed || document.hidden) return;
  session.open += 5;
  if (session.open === SILENT_SAVE_S) saveProgress(true);
  if (session.runtime && session.open >= session.runtime * 60) completeSession();
}, 5000);

function endSession() {
  if (!session) return;
  clearInterval(offerNext.timer);
  if (session.reported && session.time > 5) saveProgress(true);
  session = null;
  $('vod-frame').innerHTML = '';
}

function closeVodTitle() {
  endSession();
  title = null;
  season = null;
  $('vod-stage').hidden = true;
  $('vod-title').hidden = true;
}

window.addEventListener('pagehide', () => {
  if (!session?.reported || session.completed || session.time <= 5) return;
  navigator.sendBeacon('/api/vod/library/progress', new Blob([JSON.stringify({ item: title, at: sessionAt() })], { type: 'application/json' }));
});

/* ── Events ── */

$('vod-title').addEventListener('click', async event => {
  const target = selector => event.target.closest(selector);
  let element;
  if ((element = target('[data-vod-overview]'))) element.setAttribute('aria-expanded', element.getAttribute('aria-expanded') !== 'true');
  else if (target('[data-vod-start]')) playVod(whereToStart());
  else if (target('[data-vod-restart]')) playVod({ ...whereToStart(), time: 0 });
  else if (target('[data-vod-back]')) {
    if (history.state?.inside) history.back();
    else { history.replaceState(null, '', '/#vod'); route(); }
  } else if (target('[data-vod-pending]')) {
    const value = !isPending(title);
    await changeLibrary('pending', { item: title, value });
    renderAbout();
    $('vod-about').querySelector('[data-vod-pending]').focus();
  } else if ((element = target('[data-vod-season]'))) showSeason(Number(element.dataset.vodSeason));
  else if ((element = target('[data-vod-episode]'))) {
    const episode = Number(element.dataset.vodEpisode);
    const entry = vodEntry(title);
    const here = entry && !entry.finished && entry.season === season.season_number && entry.episode === episode;
    playVod({ season: season.season_number, episode, time: here ? entry.time : 0 });
  } else if ((element = target('[data-vod-watched]')) || (element = target('#vod-season-watched'))) {
    const single = element.dataset.vodWatched;
    const episodes = single ? [Number(single)] : season.episodes.filter(isAired).map(episode => episode.episode_number);
    const value = element.getAttribute('aria-pressed') !== 'true';
    const number = season.season_number;
    const entry = vodEntry(title);
    await changeLibrary('watched', { item: title, season: number, episodes, value });
    // Marking the one it was left at moves the series on.
    if (value && !session && entry?.listed && entry.season === number && episodes.includes(entry.episode)) {
      const last = Math.max(...episodes);
      const next = await episodeAfter(number, last);
      await changeLibrary('complete', { item: title, at: { season: number, episode: last }, next: next?.air_date ? next : null });
    }
    if (!session) renderAbout();
    const scroll = $('vod-episode-list').scrollTop;
    renderEpisodes();
    $('vod-episode-list').scrollTop = scroll;
    if (single) document.querySelector(`[data-vod-watched="${single}"]`)?.focus();
  } else if ((element = target('[data-vod-source]'))) changeSource(element.dataset.vodSource);
  else if (target('#vod-bad')) skipSource(false);
  else if (target('[data-vod-again]')) { session.tried.clear(); if (session.sources.length) changeSource(session.sources[0].id); else playVod(session); }
  else if (target('#vod-next-btn') || target('#vod-next-now')) { const { next } = session; await completeSession(); playVod(next); }
  else if (target('#vod-next-cancel')) { clearInterval(offerNext.timer); $('vod-next').hidden = true; }
  else if (target('[data-vod-close]')) {
    endSession();
    $('vod-stage').hidden = true;
    $('vod-title').className = '';
    renderAbout();
    renderEpisodes();
    window.scrollTo(0, 0);
  }
});
