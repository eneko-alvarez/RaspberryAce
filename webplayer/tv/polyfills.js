// What Chromium 53 (LG webOS 4) lacks and the page uses. esbuild converts the
// syntax, but not the missing functions.
if (!String.prototype.padStart) {
  String.prototype.padStart = function (length, fill = ' ') {
    const text = String(this);
    return text.length >= length ? text : fill.repeat(length).slice(0, length - text.length) + text;
  };
}
if (!Object.values) Object.values = object => Object.keys(object).map(key => object[key]);
if (!Object.entries) Object.entries = object => Object.keys(object).map(key => [key, object[key]]);
if (!Intl.DisplayNames) {
  const names = {
    es: 'español', en: 'inglés', ca: 'catalán', eu: 'euskera', gl: 'gallego', fr: 'francés', pt: 'portugués',
    it: 'italiano', de: 'alemán', nl: 'neerlandés', pl: 'polaco', ru: 'ruso', uk: 'ucraniano', ar: 'árabe', tr: 'turco', ro: 'rumano', el: 'griego'
  };
  Object.entries({
    spa: 'es', eng: 'en', cat: 'ca', eus: 'eu', baq: 'eu', glg: 'gl', fra: 'fr', fre: 'fr', por: 'pt', ita: 'it',
    deu: 'de', ger: 'de', nld: 'nl', dut: 'nl', pol: 'pl', rus: 'ru', ukr: 'uk', ara: 'ar', tur: 'tr', ron: 'ro', rum: 'ro', ell: 'el', gre: 'el'
  }).forEach(([code, short]) => { names[code] = names[short]; });
  Intl.DisplayNames = class { of(code) { return names[code]; } };
}
