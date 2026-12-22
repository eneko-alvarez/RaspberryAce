const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSharedState, CUSTOM_TTL_MS } = require('./shared-state');

test('shared favorites merge and survive restart; removing one preserves others', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  let store = createSharedState(file);
  store.setFavorite('content:first', true);
  store.importFavorites(['content:second', 'content:first']);
  store = createSharedState(file);
  assert.deepEqual(store.snapshot().favorites, ['content:first', 'content:second']);
  store.setFavorite('content:first', false);
  assert.deepEqual(createSharedState(file).snapshot().favorites, ['content:second']);
});

test('manual IDs expire at four hours across restarts and reopening does not extend TTL', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  let now = 1000;
  let store = createSharedState(file, () => now);
  const id = 'a'.repeat(40);
  store.addCustom(id);
  now += CUSTOM_TTL_MS - 1;
  store = createSharedState(file, () => now);
  assert.equal(store.addCustom(id).customChannels.length, 1);
  assert.equal(store.snapshot().customChannels[0].expiresAt, 1000 + CUSTOM_TTL_MS);
  now++;
  assert.deepEqual(store.snapshot().customChannels, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).customChannels, []);
  assert.equal(store.addCustom(id).customChannels[0].createdAt, now);
});

test('the old history of watched channels is erased from the file', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify({ revision: 3, favorites: ['channel:uno'], customChannels: [], recents: ['la-1', 'dos'] }));
  const store = createSharedState(file);
  assert.equal('recents' in store.snapshot(), false);
  assert.equal(fs.readFileSync(file, 'utf8').includes('la-1'), false);
  assert.deepEqual(store.snapshot().favorites, ['channel:uno']);
});

test('hidden sections survive a restart and can be shown again', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  createSharedState(file).setSectionHidden('otros/Musica', true);
  const store = createSharedState(file);
  store.setSectionHidden('cine', true);
  store.setSectionHidden('cine', true);
  assert.deepEqual(store.snapshot().hiddenSections, ['otros/Musica', 'cine']);
  store.setSectionHidden('otros/Musica', false);
  assert.deepEqual(createSharedState(file).snapshot().hiddenSections, ['cine']);
});

test('failed persistence does not acknowledge or retain an unsaved favorite', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const store = createSharedState(file);
  fs.mkdirSync(`${file}.tmp`);
  assert.throws(() => store.setFavorite('content:first', true));
  assert.deepEqual(store.snapshot().favorites, []);
});

test('HTTPS links persist with names, expire after 12 hours and preserve older state', t => {
  const { LINK_TTL_MS } = require('./shared-state');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify({ revision: 2, favorites: ['content:first'], customChannels: [] }));
  let now = 1000;
  let store = createSharedState(file, () => now);
  for (const url of ['http://example.com', 'javascript:alert(1)', 'https://user:pass@example.com', 'invalid']) {
    assert.throws(() => store.addLink('Example', url));
  }
  assert.throws(() => store.addLink('  ', 'https://example.com'));
  assert.equal(store.snapshot().revision, 2);
  store.addLink(' Example ', 'https://example.com/path?a=1&b=2');
  now += LINK_TTL_MS - 1;
  store = createSharedState(file, () => now);
  assert.equal(store.snapshot().links[0].name, 'Example');
  assert.equal(store.snapshot().links[0].expiresAt, 1000 + LINK_TTL_MS);
  assert.deepEqual(store.snapshot().favorites, ['content:first']);
  now++;
  assert.deepEqual(store.snapshot().links, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).links, []);
});
