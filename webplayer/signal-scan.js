const RETRY_FAILED_AFTER_MS = 20 * 60 * 1000;
// As long as a verdict is shown (SIGNAL_TTL_MS).
const AUTO_EVERY_MS = 3 * 60 * 60 * 1000;

// Checks channels one by one while the player is not searching, so the guide
// already knows which channels have signal before anybody presses them.
function createSignalScan({ tuner, health, now = Date.now, tick = 1000 }) {
  let queue = [];
  let job = null; // the scan somebody asked for, with its progress
  let current = null;
  const autoCheckedAt = new Map();

  function skip(channel) {
    const playing = tuner.playingSources();
    return channel.sources.some(source => playing.has(source.id));
  }

  function next() {
    if (current || !queue.length || tuner.isSearching()) return;
    const item = queue[0];
    // Unrequested checks never compete with a picture on screen.
    if (item.auto && tuner.streamCount()) return;
    queue.shift();
    const finish = () => {
      current = null;
      if (!item.auto && job && item.job === job.id) {
        job.done++;
        if (health.signal(item.channel) === 'ok') job.found++;
        if (job.done >= job.total) job.status = 'done';
      }
      next();
    };
    if (skip(item.channel)) return finish();
    const sources = health.rank(item.channel.sources, { hevc: true })
      .filter(source => !health.failedWithin(source.id, RETRY_FAILED_AFTER_MS));
    if (!sources.length) return finish();
    current = {
      item,
      race: tuner.race([sources], {
        width: item.auto || tuner.streamCount() ? 2 : 4,
        hevc: true,
        onDone(winner) {
          winner?.stream.stop();
          finish();
        }
      })
    };
  }

  const timer = setInterval(next, tick);
  timer.unref?.();

  return {
    // Someone is changing channel: give them every slot and resume later.
    yieldSlots() {
      if (!current || !tuner.isSearching()) return;
      current.race.cancel();
      queue.unshift(current.item);
      current = null;
    },
    start(label, channels) {
      this.cancel();
      job = { id: (job?.id || 0) + 1, label, total: channels.length, done: 0, found: 0, status: channels.length ? 'running' : 'done' };
      queue = [...channels.map(channel => ({ channel, job: job.id })), ...queue.filter(item => item.auto)];
      next();
      return this.snapshot();
    },
    cancel() {
      if (job?.status === 'running') job.status = 'cancelled';
      queue = queue.filter(item => item.auto);
      if (current && !current.item.auto) {
        current.race.cancel();
        current = null;
      }
      return this.snapshot();
    },
    // The favourites, when somebody opens the TV. Never again while it stays open:
    // each check opens P2P connections in the engine.
    checkOnOpening(channels) {
      for (const channel of channels) {
        if (now() - (autoCheckedAt.get(channel.id) || 0) < AUTO_EVERY_MS) continue;
        autoCheckedAt.set(channel.id, now());
        queue.push({ channel, auto: true });
      }
    },
    snapshot() {
      return { job: job && { ...job }, checking: current?.item.channel.id || null };
    },
    stop() { clearInterval(timer); current?.race.cancel(); current = null; queue = []; }
  };
}

module.exports = { createSignalScan };
