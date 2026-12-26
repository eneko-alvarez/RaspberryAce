// Players of other sites that are embedded by TMDb id, in the order they are tried.
// All of them share the same addresses: /embed/movie/<id> and /embed/tv/<id>/<season>/<episode>.
// Options go in the configured address, only for the ones that document them: others say
// that they do not have the title when they get any. {t} is the second to start at.
function vodSources(main, others) {
  const sources = [];
  for (const address of [main, ...String(others || '').split(',')]) {
    let base;
    try { base = new URL(String(address).trim()); } catch { continue; }
    if (base.protocol !== 'https:') continue;
    const id = base.hostname.replace(/^www\./, '').split('.')[0];
    if (sources.some(source => source.id === id)) continue;
    sources.push({
      id,
      url({ mediaType, id: tmdbId, season, episode, time }) {
        const url = new URL(base);
        const parts = mediaType === 'tv' ? ['tv', tmdbId, season, episode] : ['movie', tmdbId];
        url.pathname = `${url.pathname.replace(/\/$/, '')}/embed/${parts.map(encodeURIComponent).join('/')}`;
        for (const [key, value] of [...url.searchParams]) {
          if (value !== '{t}') continue;
          if (time > 0) url.searchParams.set(key, Math.floor(time));
          else url.searchParams.delete(key);
        }
        return url.href;
      }
    });
  }
  return sources;
}

module.exports = { vodSources };
