const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createVodLibrary } = require('./vod-library');
const { vodSources } = require('./vod-sources');

const show = { media_type: 'tv', tmdb_id: 1399, title: 'Serie' };
const film = { media_type: 'movie', tmdb_id: 603, title: 'Película' };

function library(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-vod-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'vod.json');
  return { store: createVodLibrary(file), reopen: () => createVodLibrary(file) };
}

test('a series has a single entry, which survives a restart', t => {
  const { store, reopen } = library(t);
  store.progress(show, { season: 1, episode: 1, time: 100, duration: 3000 });
  store.progress(show, { season: 1, episode: 2, time: 65.4, duration: 3000, source: 'uno' });
  const { titles } = reopen().snapshot();
  assert.deepEqual(Object.keys(titles), ['tv:1399']);
  const { season, episode, time, source, listed } = titles['tv:1399'];
  assert.deepEqual({ season, episode, time, source, listed }, { season: 1, episode: 2, time: 65, source: 'uno', listed: true });
});

test('finishing an episode marks it and moves on; the last one leaves the list', t => {
  const { store } = library(t);
  store.progress(show, { season: 1, episode: 10, time: 2900, duration: 3000 });
  let entry = store.complete(show, { season: 1, episode: 10 }, { season: 2, episode: 1, episode_name: 'Vuelta', air_date: '2030-01-01' }).titles['tv:1399'];
  assert.deepEqual([entry.season, entry.episode, entry.time, entry.available_from, entry.listed], [2, 1, 0, '2030-01-01', true]);
  assert.deepEqual(entry.watched, { 1: [10] });
  entry = store.complete(show, { season: 2, episode: 1 }, null).titles['tv:1399'];
  assert.deepEqual([entry.finished, entry.listed, entry.watched], [true, false, { 1: [10], 2: [1] }]);
  entry = store.progress(show, { season: 1, episode: 1 }).titles['tv:1399'];
  assert.deepEqual([entry.finished, entry.listed], [undefined, true]);
});

test('an episode that was only finished by mistake loses its mark', t => {
  const { store } = library(t);
  store.complete(show, { season: 1, episode: 1 }, { season: 1, episode: 2 });
  store.complete(show, { season: 1, episode: 2 }, { season: 1, episode: 3 });
  const entry = store.progress(show, { season: 1, episode: 2, time: 900, duration: 3000, reopened: true }).titles['tv:1399'];
  assert.deepEqual([entry.episode, entry.time, entry.watched], [2, 900, { 1: [1] }]);
  // Watching an old one again does not.
  assert.deepEqual(store.progress(show, { season: 1, episode: 1, time: 60, duration: 3000 }).titles['tv:1399'].watched, { 1: [1] });
});

test('removing a title from the list keeps its marks, and can be undone', t => {
  const { store } = library(t);
  store.complete(show, { season: 1, episode: 3 }, { season: 1, episode: 4 });
  store.complete(show, { season: 1, episode: 1 }, { season: 1, episode: 2 });
  store.progress(show, { season: 1, episode: 2 });
  let entry = store.setListed(show, false).titles['tv:1399'];
  assert.deepEqual([entry.listed, entry.watched], [false, { 1: [1, 3] }]);
  entry = store.setListed(show, true).titles['tv:1399'];
  assert.deepEqual([entry.listed, entry.episode], [true, 2]);
});

test('starting something saved for later takes it out of that list', t => {
  const { store } = library(t);
  store.setPending(show, true);
  store.setPending(film, true);
  store.setPending(film, true);
  assert.deepEqual(store.snapshot().pending.map(item => item.tmdb_id), [603, 1399]);
  assert.deepEqual(store.progress(film, { time: 5 }).pending.map(item => item.tmdb_id), [1399]);
});

test('bad data is refused', t => {
  const { store } = library(t);
  assert.throws(() => store.progress({ media_type: 'person', tmdb_id: 1 }));
  assert.throws(() => store.progress({ ...show, tmdb_id: 'x' }));
  assert.throws(() => store.progress(show, { season: 1 }));
  assert.deepEqual(store.snapshot(), { titles: {}, pending: [] });
});

test('sources keep their order, and only get the options of their own address', () => {
  const list = vodSources('https://www.uno.test/', ' https://dos.test/base/?sub=es&t={t}, https://tres.test ,no-es-una-url,https://dos.test');
  assert.deepEqual(list.map(source => source.id), ['uno', 'dos', 'tres']);
  const episode = { mediaType: 'tv', id: 1399, season: 1, episode: 2, time: 90.7 };
  assert.equal(list[0].url(episode), 'https://www.uno.test/embed/tv/1399/1/2');
  assert.equal(list[1].url(episode), 'https://dos.test/base/embed/tv/1399/1/2?sub=es&t=90');
  assert.equal(list[1].url({ mediaType: 'movie', id: 603, time: 0 }), 'https://dos.test/base/embed/movie/603?sub=es');
  assert.deepEqual(vodSources('', ''), []);
});
