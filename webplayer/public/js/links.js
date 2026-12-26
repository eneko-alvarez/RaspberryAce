// Match agenda (scraper) and links shared by hand.
let externalLinks = [];
let linkMatches = [];
let linkMatchesStatus = '';
let linkMatchesRequest;
let linkMatchesAt = 0;
const MATCHES_TTL_MS = 10 * 60 * 1000;

function initLinks() {
  $('links').innerHTML = `
    <div class="links-head">
      <button class="btn" type="button" data-link-form="link-form">Añadir enlace</button>
      <button class="btn" type="button" data-link-form="link-settings">Ajustes</button>
      <button class="btn" type="button" id="links-refresh">${icon('refresh-cw')}Actualizar</button>
    </div>
    <form id="link-form" class="link-form" hidden>
      <label>Nombre<input name="name" required maxlength="120" autocomplete="off"></label>
      <label>Enlace HTTPS<input name="url" type="url" required maxlength="4096" autocomplete="off" placeholder="https://…"></label>
      <button class="btn primary" type="submit">Guardar enlace</button>
      <button class="btn" type="button" data-cancel>Cancelar</button>
      <p class="form-error" role="alert"></p>
    </form>
    <form id="link-settings" class="link-form" hidden>
      <label>URL de la agenda<input name="url" type="url" required maxlength="4096" autocomplete="off"></label>
      <button class="btn primary" type="submit">Guardar URL</button>
      <button class="btn" type="button" data-cancel>Cancelar</button>
      <p class="form-error" role="alert"></p>
    </form>
    <div id="shared-links"></div>
    <div id="link-matches"></div>`;
  $('links').addEventListener('click', event => {
    const opener = event.target.closest('[data-link-form]');
    if (opener) openLinkForm($(opener.dataset.linkForm));
    if (event.target.closest('[data-cancel]')) event.target.closest('form').hidden = true;
    if (event.target.closest('#links-refresh')) refreshLinkMatches();
  });
  $('link-form').addEventListener('submit', event => submitLinkForm(event, async form => {
    applyStatus({ ...tvStatus, ...await api('/api/links', { name: form.elements.name.value, url: form.elements.url.value }) });
    form.reset();
  }));
  $('link-settings').addEventListener('submit', event => submitLinkForm(event, async form => {
    await api('/api/links/settings', { url: form.elements.url.value }, 'PUT');
    refreshLinkMatches();
  }));
}

async function openLinkForm(form) {
  form.hidden = false;
  form.querySelector('.form-error').textContent = '';
  form.elements[0].focus();
  if (form.id !== 'link-settings') return;
  try {
    const { url } = await api('/api/links/settings');
    if (!form.elements.url.value) form.elements.url.value = url;
  } catch (error) {
    form.querySelector('.form-error').textContent = error.message;
  }
}

async function submitLinkForm(event, save) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  form.querySelector('.form-error').textContent = '';
  try {
    await save(form);
    form.hidden = true;
  } catch (error) {
    form.querySelector('.form-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function renderSharedLinks(links) {
  const html = links.length ? `<section class="match-group"><h3>Compartidos</h3><ul class="matches">${links.map(link => `
    <li class="match"><span class="match-name">${escHtml(link.name)}</span>
      <div class="match-options"><a class="btn" href="${escHtml(link.url)}" target="_blank" rel="noopener noreferrer">Abrir</a></div></li>`).join('')}</ul></section>` : '';
  if ($('shared-links').innerHTML !== html) $('shared-links').innerHTML = html;
}

function safeUrl(href) {
  try {
    const url = new URL(href);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function updateLinkMatches() {
  const categories = new Map();
  for (const match of linkMatches) {
    const category = match.categoria || 'Sin categoría';
    if (!categories.has(category)) categories.set(category, []);
    categories.get(category).push(match);
  }
  const status = linkMatchesStatus ? `<p class="links-status" role="status">${escHtml(linkMatchesStatus)}</p>` : '';
  $('link-matches').innerHTML = status + [...categories].map(([category, matches]) => `
    <section class="match-group"><h3>${escHtml(category)}</h3><ul class="matches">${matches.map(match => {
      const options = Object.entries(match.opciones || {})
        .map(([name, href]) => [name, safeUrl(href)]).filter(([, href]) => href)
        .map(([name, href]) => `<a class="btn" href="${escHtml(href)}" target="_blank" rel="noopener noreferrer">${escHtml(name)}</a>`).join('');
      return `<li class="match"><span class="match-name">${escHtml(match.partido)}</span>
        <div class="match-options">${options || '<span class="muted">Sin enlaces todavía</span>'}</div></li>`;
    }).join('')}</ul></section>`).join('');
}

// Reading the agenda takes a while: coming back to it does not repeat it.
function openLinkMatches() {
  if (Date.now() - linkMatchesAt > MATCHES_TTL_MS) refreshLinkMatches();
}

async function refreshLinkMatches() {
  linkMatchesAt = Date.now();
  const request = {};
  linkMatchesRequest = request;
  linkMatches = [];
  linkMatchesStatus = 'Cargando partidos…';
  updateLinkMatches();
  try {
    const matches = await api('/api/links/matches', {});
    if (linkMatchesRequest !== request) return;
    linkMatches = matches;
    linkMatchesStatus = matches.length ? '' : 'No hay partidos en la agenda.';
  } catch (error) {
    if (linkMatchesRequest !== request) return;
    linkMatchesStatus = error.message;
    linkMatchesAt = 0;
  }
  updateLinkMatches();
}
