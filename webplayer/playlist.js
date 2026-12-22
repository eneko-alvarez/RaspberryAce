const http = require('http');

// Reads the unified playlist published by httproxy.
function fetchPlaylist(host, port) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://${host}:${port}/aio`, res => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`Playlist HTTP ${res.statusCode}`)); return; }
      res.setEncoding('utf8');
      let data = '';
      res.on('error', reject);
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
    const deadline = setTimeout(() => req.destroy(new Error('Playlist timeout')), 30000);
    req.on('close', () => clearTimeout(deadline));
  });
}

function extractContentId(url) {
  const match = String(url || '').match(/\/(?:content_id|pid|infohash)\/([a-fA-F0-9]{40})\//);
  return match ? match[1].toLowerCase() : null;
}

function parsePlaylist(m3u) {
  const lines = m3u.split('\n').map(line => line.trim()).filter(Boolean);
  const channels = [];
  for (let i = 0; i < lines.length; i++) {
    const info = lines[i];
    if (!info.startsWith('#EXTINF')) continue;
    // Some lists put commas and stray quotes inside the attributes, so the name
    // is whatever follows the last quoted attribute.
    const name = (info.match(/",([^"]*)$/) || info.match(/,(.+)$/))?.[1].trim();
    const attribute = key => info.match(new RegExp(`${key}="([^"]*)"`))?.[1] || '';
    let url = null;
    for (let j = i + 1; j < lines.length && j < i + 5; j++) {
      if (!lines[j].startsWith('#')) { url = lines[j]; break; }
    }
    if (!url || !name || !/^https?:\/\//.test(url)) continue;
    const contentId = extractContentId(url);
    // A malformed AceStream ID can never play.
    if (!contentId && /\/(?:content_id|pid|infohash)\//.test(url)) continue;
    channels.push({
      name,
      group: attribute('group-title') || 'Sin grupo',
      tvgId: attribute('tvg-id'),
      logo: attribute('tvg-logo'),
      contentId,
      isInfohash: /\/infohash\//.test(url),
      url
    });
  }
  return channels;
}

module.exports = { fetchPlaylist, parsePlaylist, extractContentId };
