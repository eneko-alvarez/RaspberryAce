const $ = id => document.getElementById(id);

function escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

function icon(name, extra = '') {
  return `<svg class="icon ${extra}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function setIcon(element, name) {
  element.querySelector('use').setAttribute('href', `#i-${name}`);
}

async function api(url, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(url, {
    cache: 'no-store', method,
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Error ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

// Per-device settings.
const prefs = {
  read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(`raspberryace:${key}`)) ?? fallback; } catch { return fallback; }
  },
  write(key, value) {
    try { localStorage.setItem(`raspberryace:${key}`, JSON.stringify(value)); } catch { /* private mode */ }
  }
};

// Sections that can be hidden: a category, or a group of "Más canales".
function sectionOf(channel) {
  return channel.category === 'otros' ? `otros/${channel.group}` : channel.category;
}
