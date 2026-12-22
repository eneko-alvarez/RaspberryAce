const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildGuide, parseSourceName } = require('./channel-guide');
const { parsePlaylist } = require('./playlist');

let next = 0;
const link = (name, extra = {}) => {
  const contentId = (++next).toString(16).padStart(40, '0');
  return { name, group: 'Deportes', tvgId: '', logo: '', contentId, url: `http://proxy/content_id/${contentId}/x.ts`, ...extra };
};

test('spellings of the same channel become one entry on the dial', () => {
  const guide = buildGuide([
    'DAZN LA LIGA 1 FHD 74ae --> NEW ERA', 'DAZN LaLiga 1080p **', 'DAZN LaLiga 720 *', 'DAZN LA LIGA 1 496a --> SPORT TV',
    'DAZN LA LIGA 2 4be7 --> ELCANO',
    'M. LaLiga', 'M+ LALIGA FHD f33y --> NEW ERA II', 'M+ LaLiga 720p * (2)',
    'MOVISTAR VAMOS FHD 2eae --> NEW ERA', 'M+ Vamos', 'LIGA DE CAMPEONES 2 FHD 355c --> NEW ERA', 'M. Liga de Campeones 2',
    'Esport3 1080p *', 'ESPORT 3 FHD 5d64 --> NEW ERA', 'La 1 TVE 720p **', 'LA 1 4K 2ff8 --> ELCANO', 'LA 1 Spain',
    'HYPERMOTION 2 a198 --> ELCANO', 'M. LaLiga TV Hypermotion 2', 'MOVISTAR PLUS 1080p *', 'Movistar+', 'M+'
  ].map(name => link(name)));
  assert.deepEqual(guide.map(channel => [channel.number, channel.name, channel.sources.length]), [
    [1, 'La 1', 3], [7, 'Movistar Plus+', 3], [18, 'Esport 3', 2], [20, 'M+ LaLiga', 3],
    [24, 'DAZN LaLiga', 4], [25, 'DAZN LaLiga 2', 1], [29, 'LaLiga Hypermotion 2', 2],
    [32, 'M+ Liga de Campeones 2', 2], [63, 'M+ Vamos', 2]
  ]);
});

test('foreign versions are not mixed with the Spanish channel', () => {
  const guide = buildGuide([link('Eurosport 1 1080p *'), link('Eurosport 1 HD [DE]'), link('Eurosport 1 HD (RU) 0a62 --> SPORT TV'), link('DAZN 1 Bar HD [DE]'), link('BEIN SPORTS 1 3fe0 --> SPORT TV', { tvgId: 'FR | beIN SPORTS 1' })]);
  assert.equal(guide.length, 5);
  assert.deepEqual(guide.filter(channel => channel.number).map(channel => channel.name), ['Eurosport 1']);
  assert.deepEqual(guide.filter(channel => channel.country).map(channel => channel.country).sort(), ['DE', 'DE', 'FR', 'RU']);
});

test('a link published twice is one source, with the best quality it claims', () => {
  const contentId = 'f'.repeat(40);
  const [channel] = buildGuide([link('DAZN F1', { contentId }), link('DAZN F1 FHD bb29 --> NEW ERA', { contentId })]);
  assert.equal(channel.sources.length, 1);
  assert.equal(channel.sources[0].height, 1080);
});

test('names keep their meaning when quality and provider are removed', () => {
  assert.deepEqual(parseSourceName('DAZN 4 07c4 --> NEW LOOP'), { name: 'DAZN 4', country: null, height: null, provider: 'NEW LOOP' });
  assert.deepEqual(parseSourceName('BT Sport2 (UK [1080])'), { name: 'BT Sport2', country: 'UK', height: null, provider: null });
  assert.equal(parseSourceName('ACCION (FHD) (New Era)').name, 'ACCION');
  assert.equal(parseSourceName('Матч! Премьер HD [RU]').name, 'Матч! Премьер');
});

test('manual IDs stay separate and never join a channel', () => {
  const guide = buildGuide([link('Custom 0001', { group: 'Custom' }), link('Custom 0002', { group: 'Custom' })]);
  assert.equal(guide.length, 2);
  assert.ok(guide.every(channel => channel.category === 'custom'));
});

test('playlist names survive commas and quotes, and broken IDs are dropped', () => {
  const id = 'a'.repeat(40);
  const channels = parsePlaylist([
    '#EXTM3U',
    '#EXTINF:-1 group-title="Deportes" raw-group="Movies, Sport" tvg-name="Eurosport 2" tvg-id="" tvg-logo="",Eurosport 2',
    '#EXTGRP:Deportes', `http://proxy/content_id/${id}/a.ts`,
    '#EXTINF:-1 group-title="Otros",Roto', 'http://proxy/content_id//roto.ts'
  ].join('\n'));
  assert.equal(channels.length, 1);
  assert.equal(channels[0].name, 'Eurosport 2');
  assert.equal(channels[0].contentId, id);
});

test('ids are requested as what they are: infohash or content id', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(letter => letter.repeat(40));
  const infohash = (name, id) => link(name, { contentId: id, url: `http://proxy/infohash/${id}/x.ts`, isInfohash: true });
  const at = (name, id) => link(name, { contentId: id, url: `http://proxy/content_id/${id}/x.ts` });
  const [channel] = buildGuide([
    at('DAZN F1 aaaa --> NEW LOOP', a), infohash('DAZN F1', a), at('DAZN F1 bbbb --> NEW LOOP', b),
    at('DAZN F1 cccc --> ELCANO', c), infohash('DAZN F1 (2)', d)
  ]);
  assert.deepEqual(channel.sources.map(source => [source.id, source.url.split('/')[3], source.provider]), [
    [a, 'infohash', 'NEW LOOP'], [b, 'content_id', 'NEW LOOP'], [`${b}-ih`, 'infohash', 'NEW LOOP'],
    [c, 'content_id', 'ELCANO'], [d, 'infohash', 'ACEPL']
  ]);
  const [custom] = buildGuide([{ ...at('ID aaaaaaaa', a), group: 'Custom' }]);
  assert.deepEqual(custom.sources.map(source => source.url.split('/')[3]), ['content_id', 'infohash']);
});
