const { createHash } = require('crypto');

// Turns the raw playlist (many links per channel, each with its own spelling)
// into a TV guide: one entry per real channel, with every link behind it.

const PICON_BASE = 'https://raw.githubusercontent.com/davidmuma/picons_dobleM/master/icon/';

// [dial number, display name, picon file, extra spellings]. Dial numbers are part
// of the UI (they can be typed on the keyboard), so do not renumber lightly.
const DIAL = {
  tdt: [
    [1, 'La 1', 'La 1', ['la 1 tve']],
    [2, 'La 2', 'La 2', ['la 2 tve']],
    [3, 'Antena 3', 'Antena 3'],
    [4, 'Cuatro', 'Cuatro', ['cuatro tv']],
    [5, 'Telecinco', 'Telecinco', ['tele 5', 'tele cinco']],
    [6, 'laSexta', 'La Sexta', ['la sexta', 'la 6']],
    [7, 'Movistar Plus+', 'Movistar Plus', ['m', 'm plus', 'm plus plus', 'movistar']],
    [8, 'Teledeporte', 'Teledeporte', ['tdp']],
    [9, '24 Horas', '24 Horas', ['24 h', 'canal 24 horas']],
    [10, 'Neox', 'Neox'],
    [11, 'Nova', 'Nova'],
    [12, 'Atreseries', 'Atreseries'],
    [13, 'Be Mad', 'Be Mad', ['be mad tv']],
    [14, 'Gol Play', 'GOL PLAY', ['gol', 'gol tv']],
    [15, 'Real Madrid TV', 'Real Madrid TV'],
    [16, 'ETB 1', 'ETB1'],
    [17, 'ETB 2', 'ETB2'],
    [18, 'Esport 3', 'Esport 3'],
    [19, 'DMAX', 'DMAX']
  ],
  futbol: [
    [20, 'M+ LaLiga', 'M+ LaLiga', ['m laliga tv']],
    [21, 'M+ LaLiga 2', 'M+ LaLiga 2', ['m laliga tv 2']],
    [22, 'M+ LaLiga 3', 'M+ LaLiga 3', ['m laliga tv 3']],
    [23, 'M+ LaLiga 4', 'M+ LaLiga 4', ['m laliga tv 4']],
    [24, 'DAZN LaLiga', 'DAZN LaLiga'],
    [25, 'DAZN LaLiga 2', 'DAZN LaLiga 2'],
    [26, 'DAZN LaLiga 3', 'DAZN LaLiga 3'],
    [27, 'DAZN LaLiga 4', 'DAZN LaLiga 4'],
    [28, 'LaLiga Hypermotion', 'LaLiga TV Hypermotion'],
    [29, 'LaLiga Hypermotion 2', 'LaLiga TV Hypermotion 2'],
    [30, 'LaLiga Hypermotion 3', 'LaLiga TV Hypermotion 3'],
    [31, 'M+ Liga de Campeones', 'M+ Liga de Campeones'],
    ...Array.from({ length: 10 }, (_, i) => [32 + i, `M+ Liga de Campeones ${i + 2}`, `M+ Liga de Campeones ${i + 2}`]),
    [42, 'Copa del Rey', 'M+ Copa del Rey'],
    [43, 'Copa del Rey 2', 'M+ Copa del Rey'],
    [44, 'RFEF TV', 'Primera Federación'],
    [45, 'Primera RFEF 1', 'Primera Federación', ['canal 1 1rfef']],
    [46, 'Primera RFEF 2', 'Primera Federación', ['canal 2 1rfef']]
  ],
  deportes: [
    [50, 'DAZN 1', 'DAZN 1'],
    [51, 'DAZN 2', 'DAZN 2'],
    [52, 'DAZN 3', 'DAZN 3'],
    [53, 'DAZN 4', 'DAZN 4'],
    [54, 'DAZN 1 Bar', 'DAZN 1 BAR'],
    [55, 'DAZN 2 Bar', 'DAZN 2 BAR'],
    [56, 'M+ Deportes', 'M+ Deportes'],
    ...Array.from({ length: 6 }, (_, i) => [57 + i, `M+ Deportes ${i + 2}`, `M+ Deportes ${i + 2}`]),
    [63, 'M+ Vamos', 'M+ Vamos', ['vamos']],
    [64, 'M+ Vamos 2', 'M+ Vamos 2'],
    [65, 'M+ Vamos 3', 'M+ Vamos 3'],
    [66, 'M+ Ellas Vamos', 'M+ Ellas Vamos'],
    [67, 'Eurosport 1', 'Eurosport 1', ['eurosport']],
    [68, 'Eurosport 2', 'Eurosport 2'],
    [69, 'M+ Golf', 'M+ Golf'],
    [70, 'M+ Golf 2', 'M+ Golf 2'],
    [71, 'Tennis Channel', 'Tennis Channel', ['canal de tenis']],
    [72, 'SuperTennis', null, ['super tennis']],
    [73, 'M+ Baloncesto', 'M+ Baloncesto'],
    ...Array.from({ length: 4 }, (_, i) => [74 + i, `M+ Baloncesto ${i + 2}`, `M+ Baloncesto ${i + 2}`]),
    [78, 'DAZN Baloncesto', 'DAZN Baloncesto'],
    [79, 'DAZN Baloncesto 2', 'DAZN Baloncesto 2'],
    [80, 'DAZN Baloncesto 3', 'DAZN Baloncesto 3'],
    [81, 'NBA TV', 'Sport NBA'],
    [82, 'NBA League Pass', 'Sport NBA'],
    [83, 'OneToro', 'Onetoro', ['one toro', 'onetoro tv']],
    [84, 'UFC', null, ['paramount ufc', 'fox premium ufc']]
  ],
  motor: [
    [90, 'DAZN F1', 'DAZN F1'],
    [91, 'DAZN MotoGP', 'DAZN MotoGP'],
    [92, 'Canal Motor', null],
    [93, 'Red Bull TV', 'Red Bull TV', ['red bull']],
    [94, 'Motorvision', 'Motorvision TV', ['motorvision tv']],
    [95, 'Rally TV', 'Rally TV'],
    [96, 'Motors TV', null],
    [97, 'Retrovision Motor', null],
    [98, 'Sky Sport F1', 'Sky Sport F1'],
    [99, 'Sky Sport MotoGP', null]
  ],
  cine: [
    [100, 'M+ Estrenos', 'M+ Estrenos'],
    [101, 'M+ Hits', 'M+ Hits'],
    [102, 'M+ Acción', 'M+ Acción'],
    [103, 'M+ Comedia', 'M+ Comedia'],
    [104, 'M+ Drama', 'M+ Drama'],
    [105, 'M+ Clásicos', 'M+ Clásicos'],
    [106, 'M+ Cine Español', 'M+ Cine Español'],
    [107, 'M+ Originales', 'M+ Originales'],
    [108, 'M+ Indie', 'M+ Indie'],
    [109, 'M+ Romance', 'M+ Romance'],
    [110, 'M+ Terror', 'M+ Terror'],
    [111, 'M+ Western', 'M+ Wéstern'],
    [112, 'Calle 13', 'Calle 13'],
    [113, 'AXN Movies', 'AXN Movies'],
    [114, 'SYFY', null],
    [115, 'AMC', 'AMC'],
    [116, 'TCM', 'TCM'],
    [117, 'Warner TV', 'Warner TV'],
    [118, 'Comedy Central', 'Comedy Central'],
    [119, 'Cosmo', 'Cosmo'],
    [120, 'Dark', 'DARK'],
    [121, 'Somos', 'Somos'],
    [122, 'FlixOlé', 'Canal FlixOlé 1', ['flixole 1']],
    [123, 'SkyShowtime 1', 'SkyShowtime'],
    [124, 'HBO Max Avances', 'HBO Max Avances'],
    [125, 'M+ Series', 'M+ Series']
  ],
  documentales: [
    [140, 'M+ Documentales', 'M+ Documentales'],
    [141, 'National Geographic', 'National Geographic', ['m national geographic', 'nat geo']],
    [142, 'Nat Geo Wild', 'Nat Geo Wild', ['national geographic wild']],
    [143, 'Historia', 'Historia', ['canal historia']],
    [144, 'Discovery', 'Discovery', ['discovery channel']],
    [145, 'Caza y Pesca', 'Caza y Pesca'],
    [146, 'Canal Cocina', 'Canal Cocina', ['cocina']],
    [147, 'Crimen + Investigación', 'Crimen+Investigación', ['crime and investigation']],
    [148, 'M+ Vacaciones', 'M+ Vacaciones'],
    [149, 'Love Nature', 'Love Nature']
  ],
  infantil: [
    [160, 'Disney Channel', 'Disney Channel'],
    [161, 'Disney Junior', 'Disney Junior', ['disney jr']],
    [162, 'Nickelodeon', 'Nickelodeon'],
    [163, 'Nick Junior', 'Nick JR', ['nick jr']],
    [164, 'Boing', 'Boing'],
    [165, 'Baby TV', 'Baby TV'],
    [166, 'Cartoon Network', null]
  ]
};

const CATEGORIES = [
  ['futbol', 'Fútbol'],
  ['deportes', 'Deportes'],
  ['motor', 'Motor'],
  ['tdt', 'TDT'],
  ['cine', 'Cine y series'],
  ['documentales', 'Documentales'],
  ['infantil', 'Infantil'],
  ['custom', 'Mis IDs'],
  ['otros', 'Más canales']
].map(([id, name]) => ({ id, name }));

// Families where "X 1" and "X" are the same channel.
const FIRST_IS_IMPLICIT = /^(dazn laliga|m laliga|laliga hypermotion|m liga de campeones|m deportes|m vamos|m golf|m baloncesto|dazn baloncesto|dazn motogp|copa del rey|rfef tv) 1$/;
// Movie channels that some lists publish without the "M+" prefix.
const BARE_MOVISTAR = /^(accion|estrenos|comedia|drama|originales|clasicos|western|hits|indie|romance|terror|documentales|cine espanol|series|vacaciones)$/;
const COUNTRY = /[[(]\s*([A-Z]{2})\s*(?:[[(]?\s*\d{3,4}p?\s*[\])]?)?\s*[\])]/;
const NOT_COUNTRY = new Set(['HD', 'SD', 'TV', 'VPN']);
const QUALITY = /(^|[\s([])(4k|uhd|2160p?|1080[pi]?|fhdp?|720p?|hdp?|576[pi]?|540p|480p|360p|sdp?)(?=$|[\s)\]])/gi;

function qualityHeight(token) {
  const value = token.toLowerCase();
  if (/^(4k|uhd|2160)/.test(value)) return 2160;
  if (/^(1080|fhd)/.test(value)) return 1080;
  if (/^(720|hd)/.test(value)) return 720;
  return 480;
}

function normalize(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Splits a playlist name such as "DAZN LA LIGA 1 FHD 74ae --> NEW ERA" into its parts.
function parseSourceName(rawName, tvgId = '') {
  let name = String(rawName || '');
  let provider = null;
  const arrow = name.match(/^(.*?)\s*-->\s*(.*)$/);
  if (arrow) {
    provider = arrow[2].replace(/\s+[IVX]+$/, '').trim() || null;
    // The token before the arrow is the start or end of the link ID, not the name.
    name = arrow[1].replace(/\s+(?:[0-9a-f]{4}|(?=[0-9a-z]*\d)[0-9a-z]{4})$/i, '');
  }
  // Lists without a signature still leave a mark: one or two asterisks, or a tag.
  provider ||= name.match(/\((new era|new loop|elcano|shickat)\)/i)?.[1].toUpperCase()
    || (/shickat/i.test(name) ? 'SHICKAT' : name.match(/\s(\*{1,2})(?=\s|$)/)?.[1]) || null;
  name = name
    .replace(/\s*shickat\s*\|.*$/i, '')
    .replace(/\s*elcano\.top.*$/i, '')
    .replace(/\((?:new era|new loop|elcano|shickat|solo eventos|opt-?\d+|\d|)\)/gi, ' ')
    .replace(/\*+/g, ' ');

  let country = null;
  const tag = name.match(COUNTRY);
  if (tag && !NOT_COUNTRY.has(tag[1])) {
    country = tag[1];
    name = name.replace(tag[0], ' ');
  } else if (/\sSpain$/.test(name.trim())) {
    country = 'ES';
    name = name.trim().replace(/\sSpain$/, '');
  } else {
    country = String(tvgId || '').match(/^([A-Z]{2}) \| /)?.[1] || null;
  }

  let height = null;
  name = name.replace(QUALITY, (_, before, token) => {
    height = Math.max(height || 0, qualityHeight(token));
    return before;
  });
  name = name.replace(/[[(]\s*[\])]?/g, m => (/[\])]/.test(m) ? ' ' : m)).replace(/\s+/g, ' ').trim();
  return { name: name || String(rawName || '').trim(), country: country === 'ES' ? null : country, height, provider };
}

function canonicalKey(name) {
  let key = String(name).trim()
    .replace(/^(?:m\+|m\.|movistar\s*plus\+?|movistar\+?)(?=\s|$)\s*/i, 'm ')
    .trim();
  // "M+" on its own is the Movistar Plus+ channel.
  key = normalize(key)
    .replace(/(\p{L})(\d)/gu, '$1 $2')
    .replace(/\s+/g, ' ')
    .replace(/\bla liga\b/g, 'laliga')
    .replace(/\bmoto gp\b/g, 'motogp')
    .replace(/^(?:m )?(?:laliga )?(?:tv )?hypermotion/, 'laliga hypermotion')
    .replace(/^(?:liga de )?campeones/, 'm liga de campeones')
    .replace(/^sky sports f 1$/, 'sky sport f 1');
  if (BARE_MOVISTAR.test(key)) key = `m ${key}`;
  if (FIRST_IS_IMPLICIT.test(key)) key = key.replace(/ 1$/, '');
  return key;
}

const KNOWN = new Map();
for (const [category, rows] of Object.entries(DIAL)) {
  for (const [number, name, picon, aliases = []] of rows) {
    const entry = { number, name, category, logo: picon ? `${PICON_BASE}${encodeURIComponent(picon)}.png` : null };
    for (const spelling of [canonicalKey(name), ...aliases]) {
      const key = canonicalKey(spelling);
      if (!KNOWN.has(key)) KNOWN.set(key, entry);
    }
  }
}

function slug(value) {
  return value.replace(/ /g, '-');
}

// Spanish pay-TV brands stay in their section even when they are not on the dial.
function looseCategory(key, country) {
  if (country) return 'otros';
  if (/^(m (?!\d)|dazn |laliga|copa del rey|supercopa)/.test(key)) {
    return /laliga|campeones|mundial|copa|fifa/.test(key) ? 'futbol' : 'deportes';
  }
  return 'otros';
}

// Lists that publish infohashes and content ids mixed, all labelled as content ids.
const MIXED_LISTS = new Set(['NEW LOOP']);
const asInfohash = url => url.replace('/content_id/', '/infohash/');

function buildGuide(rawChannels) {
  // An id that one list labels as an infohash is one in every list.
  const infohashes = new Set(rawChannels.filter(raw => raw.isInfohash).map(raw => raw.contentId));
  const byId = new Map();
  for (const raw of rawChannels) {
    const custom = raw.group === 'Custom';
    const parsed = parseSourceName(raw.name, raw.tvgId);
    const key = custom ? `id ${raw.contentId}` : canonicalKey(parsed.name);
    if (!key && !custom) continue;
    const known = !custom && !parsed.country ? KNOWN.get(key) : null;
    const id = known
      ? slug(canonicalKey(known.name))
      : slug(parsed.country ? `${key} ${parsed.country.toLowerCase()}` : key);

    let channel = byId.get(id);
    if (!channel) {
      const category = custom ? 'custom' : known ? known.category : looseCategory(key, parsed.country);
      channel = {
        id,
        number: known?.number ?? null,
        name: known?.name || parsed.name,
        category,
        group: custom ? 'Mis IDs' : raw.group,
        country: parsed.country,
        logo: known?.logo || null,
        expiresAt: raw.expiresAt,
        sources: []
      };
      byId.set(id, channel);
    }
    if (!known && !custom && channel.name === channel.name.toUpperCase() && parsed.name !== parsed.name.toUpperCase()) {
      channel.name = parsed.name;
    }
    if (!channel.logo && /^https?:\/\//.test(raw.logo || '')) channel.logo = raw.logo;

    // The same link is often published several times under different names.
    const sourceId = raw.contentId || createHash('sha1').update(raw.url).digest('hex');
    const same = channel.sources.find(source => source.id === sourceId);
    if (same) {
      same.height = Math.max(same.height || 0, parsed.height || 0) || null;
    } else {
      const isInfohash = infohashes.has(raw.contentId);
      const source = {
        id: sourceId,
        url: isInfohash ? asInfohash(raw.url) : raw.url,
        name: raw.name,
        height: parsed.height,
        provider: parsed.provider || (isInfohash ? 'ACEPL' : null)
      };
      channel.sources.push(source);
      // Nothing says which kind this id is: try both, and the history keeps the good one.
      if (raw.contentId && !isInfohash && (custom || MIXED_LISTS.has(parsed.provider))) {
        channel.sources.push({ ...source, id: `${sourceId}-ih`, url: asInfohash(raw.url) });
      }
    }
  }
  const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
  return [...byId.values()].sort((a, b) =>
    (a.number ?? Infinity) - (b.number ?? Infinity) || collator.compare(a.name, b.name));
}

module.exports = { buildGuide, parseSourceName, canonicalKey, normalize, CATEGORIES, KNOWN };
