const fs = require('fs');
const path = require('path');

const LINK_TTL_MS = 12 * 60 * 60 * 1000;

const CUSTOM_TTL_MS = 4 * 60 * 60 * 1000;

function createSharedState(file, now = Date.now) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let state = { revision: 0, favorites: [], customChannels: [], links: [], hiddenSections: [] };
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isSafeInteger(state.revision) || !Array.isArray(state.favorites) || !Array.isArray(state.customChannels)) {
      throw new Error('Invalid shared state');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (!Array.isArray(state.links)) state.links = [];
  if (!Array.isArray(state.hiddenSections)) state.hiddenSections = [];

  function commit(next) {
    next.revision = state.revision + 1;
    // Rename in the same directory keeps readers from seeing a partial file.
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    state = next;
  }

  // Earlier versions kept the last channels watched.
  if (state.recents) {
    const { recents, ...rest } = state;
    commit(rest);
  }

  function snapshot() {
    const customChannels = state.customChannels.filter(channel => channel.expiresAt > now());
    const links = state.links.filter(link => link.expiresAt > now());
    if (customChannels.length !== state.customChannels.length || links.length !== state.links.length) {
      commit({ ...state, customChannels, links });
    }
    return structuredClone(state);
  }

  return {
    snapshot,
    // Turns v1 favourites (one per link) into channel favourites. `resolve` returns
    // the channel id for an old key, or null while its link is not in the lists.
    migrateFavorites(resolve) {
      const favorites = [];
      for (const key of state.favorites) {
        const id = key.startsWith('channel:') ? null : resolve(key);
        favorites.push(id ? `channel:${id}` : key);
      }
      const unique = [...new Set(favorites)];
      if (unique.join('\n') === state.favorites.join('\n')) return;
      if (!fs.existsSync(`${file}.v1`)) fs.copyFileSync(file, `${file}.v1`);
      commit({ ...state, favorites: unique });
    },
    setSectionHidden(section, hidden) {
      const hiddenSections = state.hiddenSections.filter(other => other !== section);
      if (hidden) hiddenSections.push(section);
      commit({ ...state, hiddenSections });
    },
    getMatchSource() {
      return state.matchSource;
    },
    setMatchSource(url) {
      commit({ ...state, matchSource: url });
    },
    addLink(name, rawUrl) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
        throw new Error('Introduce un nombre de hasta 120 caracteres');
      }
      let url;
      try { url = new URL(rawUrl); } catch { throw new Error('Introduce un enlace HTTPS válido'); }
      if (typeof rawUrl !== 'string' || rawUrl.length > 4096 || url.protocol !== 'https:' || url.username || url.password) {
        throw new Error('Introduce un enlace HTTPS sin credenciales');
      }
      const current = snapshot();
      const createdAt = now();
      current.links.push({ name: name.trim(), url: url.href, createdAt, expiresAt: createdAt + LINK_TTL_MS });
      commit(current);
      return snapshot();
    },
    setFavorite(key, favorite) {
      const current = snapshot();
      const favorites = new Set(current.favorites);
      if (favorite) favorites.add(key);
      else favorites.delete(key);
      commit({ ...current, favorites: [...favorites] });
      return snapshot();
    },
    importFavorites(keys) {
      const current = snapshot();
      commit({ ...current, favorites: [...new Set([...current.favorites, ...keys])] });
      return snapshot();
    },
    addCustom(contentId) {
      const current = snapshot();
      // Reopening the same ID does not extend its original four hours.
      if (!current.customChannels.some(channel => channel.contentId === contentId)) {
        const createdAt = now();
        current.customChannels.unshift({ contentId, createdAt, expiresAt: createdAt + CUSTOM_TTL_MS });
        commit(current);
      }
      return snapshot();
    }
  };
}

module.exports = { createSharedState, CUSTOM_TTL_MS, LINK_TTL_MS };
