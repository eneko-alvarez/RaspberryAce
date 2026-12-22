const fs = require('fs');
const path = require('path');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// A verdict is shown in the guide for this long; ranking keeps using it afterwards.
const SIGNAL_TTL_MS = 3 * HOUR;
const FORGET_AFTER_MS = 14 * DAY;

// Remembers how each link behaved, so the next zap starts with the one that works.
function createSourceHealth(file, now = Date.now) {
  let records = new Map();
  let providers = {};
  let saveTimer = null;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    records = new Map(Object.entries(saved.links));
    providers = saved.providers;
  } catch (error) {
    // This is only a cache: start again if it is missing or damaged.
    if (error.code !== 'ENOENT') console.error('Source history discarded:', error.message);
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    for (const [id, record] of records) {
      if (now() - Math.max(record.okAt || 0, record.failAt || 0, record.demotedAt || 0) > FORGET_AFTER_MS) records.delete(id);
    }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ links: Object.fromEntries(records), providers }), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.error('Could not save source history:', error.message);
    }
  }

  function update(id, change) {
    records.set(id, { ...records.get(id), ...change });
    if (!saveTimer) {
      saveTimer = setTimeout(save, 3000);
      saveTimer.unref?.();
    }
  }

  // Some lists are mostly alive and others mostly dead. Old results fade out.
  function learn(provider, worked) {
    const { ok = 0, fail = 0 } = providers[provider || ''] || {};
    providers[provider || ''] = { ok: ok * 0.97 + (worked ? 1 : 0), fail: fail * 0.97 + (worked ? 0 : 1) };
  }

  function reliability(provider) {
    const { ok = 0, fail = 0 } = providers[provider || ''] || {};
    return (ok + 1) / (ok + fail + 2);
  }

  const isOk = record => Boolean(record?.okAt && record.okAt >= (record.failAt || 0));

  const isDemoted = record => Boolean(record?.demotedAt && now() - record.demotedAt < 6 * HOUR);

  function score(source, hevc) {
    const record = records.get(source.id) || {};
    const height = record.height || source.height || 0;
    // 4K links are heavy and rarely keep up, so Full HD goes first.
    let points = height >= 2160 ? 12 : height >= 1080 ? 20 : height >= 720 ? 14 : height ? 2 : 10;
    points += (reliability(source.provider) - 0.5) * 50;
    const age = now() - Math.max(record.okAt || 0, record.failAt || 0);
    if (isOk(record)) {
      points += age < 6 * HOUR ? 100 : age < 2 * DAY ? 70 : 35;
    } else if (record.failAt) {
      points -= age < HOUR ? 80 : age < 12 * HOUR ? 45 : 15;
      points -= Math.min(record.failsInARow || 1, 5) * 4;
      if (record.okAt && now() - record.okAt < 2 * DAY) points += 30;
    }
    // Still ahead of unknown links: it may be the only one that works.
    if (isDemoted(record)) points -= 60;
    if (record.codec && record.codec !== 'h264' && !(record.codec === 'hevc' && hevc)) points -= 200;
    return points;
  }

  return {
    save,
    get: id => records.get(id) || null,
    ok({ id, provider }, { height = null, codec = null, startMs = null } = {}) {
      learn(provider, true);
      update(id, { okAt: now(), failsInARow: 0, height, codec, startMs });
    },
    fail({ id, provider }) {
      learn(provider, false);
      update(id, { failAt: now(), failsInARow: (records.get(id)?.failsInARow || 0) + 1 });
    },
    // The viewer asked for another link: it plays, but not well enough.
    demote(id) { update(id, { demotedAt: now() }); },
    failedWithin(id, ms) {
      const record = records.get(id);
      return Boolean(record?.failAt && !isOk(record) && now() - record.failAt < ms);
    },
    isDemoted: id => isDemoted(records.get(id)),
    rank(sources, { hevc = false } = {}) {
      return sources
        .map((source, index) => ({ source, index, points: score(source, hevc) }))
        .sort((a, b) => b.points - a.points || a.index - b.index)
        .map(item => item.source);
    },
    state(id) {
      const record = records.get(id);
      if (!record) return 'unknown';
      if (isOk(record)) return now() - record.okAt < SIGNAL_TTL_MS ? 'ok' : 'unknown';
      return record.failAt && now() - record.failAt < SIGNAL_TTL_MS ? 'down' : 'unknown';
    },
    // 'ok' if any link worked recently, 'down' only when every one failed.
    signal(channel) {
      let down = 0;
      for (const source of channel.sources) {
        const state = this.state(source.id);
        if (state === 'ok') return 'ok';
        if (state === 'down') down++;
      }
      return down && down === channel.sources.length ? 'down' : 'unknown';
    }
  };
}

module.exports = { createSourceHealth, SIGNAL_TTL_MS };
