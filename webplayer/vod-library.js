const fs = require('fs');
const path = require('path');

const MEDIA_TYPES = ['movie', 'tv'];

// What has been watched, where each title was left and what is saved for later.
// Shared by every device in the house, like the favourite channels.
function createVodLibrary(file, now = Date.now) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let state = { titles: {}, pending: [] };
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!state.titles || !Array.isArray(state.pending)) throw new Error('Invalid VOD library');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  function commit() {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    return snapshot();
  }

  function snapshot() {
    return structuredClone(state);
  }

  function cleanItem(item) {
    const id = Number(item?.tmdb_id);
    if (!MEDIA_TYPES.includes(item?.media_type) || !Number.isInteger(id) || id <= 0) throw new Error('Título no válido');
    const text = (value, max = 300) => typeof value === 'string' && value ? value.slice(0, max) : null;
    return {
      tmdb_id: id, media_type: item.media_type, title: text(item.title) || 'Sin título',
      poster_path: text(item.poster_path), backdrop_path: text(item.backdrop_path),
      release_date: text(item.release_date, 10), first_air_date: text(item.first_air_date, 10),
      vote_average: Number(item.vote_average) || 0
    };
  }

  const keyOf = item => `${item.media_type}:${item.tmdb_id}`;
  const counter = value => Number.isInteger(Number(value)) && Number(value) >= 0 && value !== null && value !== '' ? Number(value) : null;
  const seconds = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Math.round(Number(value)) : 0;

  function position(item, at) {
    if (item.media_type === 'movie') return {};
    const season = counter(at?.season);
    const episode = counter(at?.episode);
    if (season === null || !episode) throw new Error('Falta la temporada o el episodio');
    return {
      season, episode,
      episode_name: typeof at.episode_name === 'string' ? at.episode_name.slice(0, 200) : '',
      // An episode that has not been released yet waits out of sight.
      available_from: /^\d{4}-\d{2}-\d{2}$/.test(at.air_date || '') ? at.air_date : null
    };
  }

  function mark(entry, season, episodes, watched) {
    const set = new Set(entry.watched?.[season] || []);
    for (const episode of episodes) watched ? set.add(episode) : set.delete(episode);
    entry.watched = { ...entry.watched, [season]: [...set].sort((a, b) => a - b) };
    if (!set.size) delete entry.watched[season];
  }

  return {
    snapshot,

    // Where a title is being watched right now.
    progress(rawItem, at = {}) {
      const item = cleanItem(rawItem);
      const key = keyOf(item);
      state.titles[key] = {
        watched: state.titles[key]?.watched || {}, ...item, ...position(item, at),
        time: seconds(at.time), duration: seconds(at.duration),
        source: typeof at.source === 'string' ? at.source.slice(0, 60) : null,
        listed: true, updated_at: now()
      };
      state.pending = state.pending.filter(other => keyOf(other) !== key);
      return commit();
    },

    // Finished: a series goes on to `next`, and leaves the list if there is none.
    complete(rawItem, at = {}, next = null) {
      const item = cleanItem(rawItem);
      const key = keyOf(item);
      const done = position(item, at);
      const entry = { watched: {}, ...state.titles[key], ...item };
      if (item.media_type === 'tv') mark(entry, done.season, [done.episode], true);
      Object.assign(entry, next ? position(item, next) : done, {
        time: 0, duration: 0, finished: !next, listed: Boolean(next), updated_at: now()
      });
      if (at.source) entry.source = String(at.source).slice(0, 60);
      state.titles[key] = entry;
      state.pending = state.pending.filter(other => keyOf(other) !== key);
      return commit();
    },

    setWatched(rawItem, season, episodes, watched) {
      const item = cleanItem(rawItem);
      const key = keyOf(item);
      const numbers = Array.isArray(episodes) ? episodes.map(Number).filter(number => Number.isInteger(number) && number > 0) : [];
      if (item.media_type !== 'tv' || counter(season) === null || !numbers.length) throw new Error('Episodios no válidos');
      const entry = { watched: {}, listed: false, updated_at: now(), ...state.titles[key], ...item };
      mark(entry, counter(season), numbers, watched);
      state.titles[key] = entry;
      return commit();
    },

    // Takes a title out of "Seguir viendo" (or back). What was watched stays marked.
    setListed(rawItem, listed) {
      const entry = state.titles[keyOf(cleanItem(rawItem))];
      if (entry) entry.listed = Boolean(listed);
      return commit();
    },

    setPending(rawItem, pending) {
      const item = cleanItem(rawItem);
      state.pending = state.pending.filter(other => keyOf(other) !== keyOf(item));
      if (pending) state.pending.unshift({ ...item, added_at: now() });
      return commit();
    }
  };
}

module.exports = { createVodLibrary };
