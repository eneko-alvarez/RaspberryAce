const RACE_WIDTH = 4;
// Links that work show video in about five seconds. After PATIENCE a silent link
// gives its slot to the next one; if nobody is waiting it may go on up to MAX.
const PATIENCE_MS = 9000;
// The engine sometimes opens a good link and gets stuck; opening it again helps.
const REOPEN_PAUSE_MS = 600;
const MAX_REOPENS = 2;
const MAX_WAIT_MS = 25000;
// A better picture that is about to arrive is worth this short wait.
const QUALITY_GRACE_MS = 1500;
// A link the viewer rejected lets the others arrive first for this long.
const REJECTED_GRACE_MS = 4000;
// Looking for another link while one is on screen: do not keep the viewer waiting.
const SWITCH_LIMIT_MS = 25000;
const JUST_FAILED_MS = 30 * 60 * 1000;
const VIEWER_TIMEOUT_MS = 75000;
const TUNE_ABANDONED_MS = 20000;
const BROWSER_CODECS = new Set(['h264']);

// Finds a working link for a channel by trying several at once, and keeps the
// winning stream alive while somebody watches it.
function createTuner({ health, startStream, slots = 5, raceWidth = RACE_WIDTH, timing = {}, onTuned = () => {}, onActivity = () => {} }) {
  const time = {
    patience: PATIENCE_MS, max: MAX_WAIT_MS, reopenPause: REOPEN_PAUSE_MS, grace: QUALITY_GRACE_MS, rejectedGrace: REJECTED_GRACE_MS, switchLimit: SWITCH_LIMIT_MS,
    tick: 250, busyRetry: 1500, ...timing
  };
  const streams = new Map(); // token -> playing stream
  const tunes = new Map(); // tune id -> search in progress or finished
  let attemptsRunning = 0;
  let counter = 0;

  const freeSlots = () => slots - streams.size - attemptsRunning;

  // Runs one search. `groups` are tried in order: the second one only starts when
  // every link of the first has failed. After `limit` the search gives up.
  // `rejectedId` only wins if no other link arrives shortly after it.
  function race(groups, { width = raceWidth, hevc = false, limit = Infinity, rejectedId = null, onDone }) {
    const deadline = Date.now() + limit;
    const states = new Map(groups.flat().map(source => [source.id, 'waiting']));
    const running = new Map();
    const pending = groups.map(group => [...group]);
    const retries = new Map();
    const reopened = new Map(); // source id -> times
    let finished = false;
    let graceTimer = null;
    let notBefore = 0;

    // Another audio track of a link that works says nothing about the link.
    const blame = source => { if (!source.audio) health.fail(source); };

    function end(attempt) {
      if (running.delete(attempt.source.id)) attemptsRunning--;
    }

    function settle(winner) {
      if (finished) return;
      finished = true;
      clearInterval(ticker);
      clearTimeout(graceTimer);
      for (const attempt of [...running.values()]) {
        end(attempt);
        if (attempt !== winner) {
          attempt.stream.stop();
          if (states.get(attempt.source.id) === 'trying') states.set(attempt.source.id, 'waiting');
        }
      }
      if (winner) states.set(winner.source.id, 'ok');
      onDone(winner || null);
    }

    function launch(source) {
      const attempt = { source, info: null, startedAt: Date.now() };
      running.set(source.id, attempt);
      attemptsRunning++;
      states.set(source.id, 'trying');
      attempt.stream = startStream(source, {
        onReady(info) {
          if (finished || !running.has(source.id)) return;
          health.ok(source, info);
          if (!BROWSER_CODECS.has(info.codec) && !(info.codec === 'hevc' && hevc)) {
            end(attempt);
            attempt.stream.stop();
            states.set(source.id, 'incompatible');
            return pump();
          }
          attempt.info = info;
          const rejected = item => item.source.id === rejectedId || health.isDemoted(item.source.id);
          const ready = () => [...running.values()].filter(item => item.info)
            .sort((a, b) => rejected(a) - rejected(b) || Math.min(b.info.height, 1080) - Math.min(a.info.height, 1080))[0];
          const others = [...running.values()].filter(item => !item.info);
          const better = others.some(item => Math.min(item.source.height || 0, 1080) > info.height);
          const waitFor = rejected(attempt) ? others.length && time.rejectedGrace : better && time.grace;
          if (!waitFor) settle(ready());
          else if (!graceTimer) {
            graceTimer = setTimeout(() => {
              graceTimer = null;
              const best = ready();
              if (best) settle(best);
            }, waitFor);
          }
        },
        onFail(reason) {
          if (finished || !running.has(source.id)) return;
          end(attempt);
          const tries = retries.get(source.id) || 0;
          if (reason === 'busy' && tries < 3) {
            retries.set(source.id, tries + 1);
            states.set(source.id, 'waiting');
            pending[0].push(source);
            notBefore = Date.now() + time.busyRetry;
            return;
          }
          if (reason === 'unresolved' && !tries) {
            retries.set(source.id, 1);
            states.set(source.id, 'waiting');
            pending[0].unshift(source);
            notBefore = Date.now() + time.reopenPause;
            return;
          }
          if (reason !== 'busy') blame(source);
          states.set(source.id, 'failed');
          pump();
        },
        onEnd() {
          if (finished) { attempt.onEnd?.(); return; }
          if (!running.has(source.id)) return;
          end(attempt);
          blame(source);
          states.set(source.id, 'failed');
          pump();
        }
      });
    }

    function pump() {
      if (finished) return;
      while (pending.length > 1 && !pending[0].length && !running.size) pending.shift();
      while (pending[0].length && running.size < width && freeSlots() > 0 && Date.now() >= notBefore) {
        launch(pending[0].shift());
      }
      if (!running.size && !pending.some(group => group.length)) settle(null);
    }

    const ticker = setInterval(() => {
      if (Date.now() > deadline && ![...running.values()].some(attempt => attempt.info)) return settle(null);
      const waiting = pending.some(group => group.length);
      for (const attempt of [...running.values()]) {
        const age = Date.now() - attempt.startedAt;
        const { source } = attempt;
        const reopens = reopened.get(source.id) || 0;
        const reopen = reopens < MAX_REOPENS && health.isPromising(source);
        if (attempt.info || age < (waiting || reopen ? time.patience : time.max)) continue;
        end(attempt);
        attempt.stream.stop();
        if (reopen) {
          reopened.set(source.id, reopens + 1);
          states.set(source.id, 'waiting');
          pending[pending.length - 1].push(source);
          notBefore = Date.now() + time.reopenPause;
          continue;
        }
        blame(source);
        states.set(source.id, 'failed');
      }
      pump();
    }, time.tick);

    // Start on the next turn so the caller has its handle before anything settles.
    setImmediate(pump);
    return {
      states,
      cancel() {
        if (finished) return;
        finished = true;
        clearInterval(ticker);
        clearTimeout(graceTimer);
        for (const attempt of [...running.values()]) {
          end(attempt);
          attempt.stream.stop();
        }
      }
    };
  }

  function closeStream(token) {
    const playing = streams.get(token);
    if (!playing) return;
    streams.delete(token);
    playing.stream.stop();
  }

  function release(clientId, exceptToken = null) {
    for (const [token, playing] of streams) {
      if (token === exceptToken) continue;
      if (playing.viewers.delete(clientId) && !playing.viewers.size) closeStream(token);
    }
  }

  function cancel(tuneId) {
    const tune = tunes.get(tuneId);
    if (!tune) return;
    tune.race?.cancel();
    tunes.delete(tuneId);
  }

  function describe(tune) {
    const playing = tune.token && streams.get(tune.token);
    return {
      id: tune.id,
      channelId: tune.channelId,
      status: tune.status,
      sources: tune.order.map(id => ({ id, state: tune.race ? tune.race.states.get(id) : id === tune.sourceId ? 'ok' : 'waiting' })),
      ...(playing && {
        sourceId: playing.source.id,
        height: playing.info.height,
        audioTracks: playing.info.audio || [],
        audio: playing.source.audio || 0,
        url: `/live/${tune.token}/index.m3u8?client=${encodeURIComponent(tune.clientId)}`
      })
    };
  }

  function complete(tune, token) {
    tune.status = 'ready';
    tune.token = token;
    tune.sourceId = streams.get(token).source.id;
    streams.get(token).viewers.set(tune.clientId, Date.now());
    release(tune.clientId, token);
    onTuned(tune.channelId);
  }

  // reason: 'zap' (new channel), 'switch' (the viewer wants another link), 'stalled'
  // (the picture froze), 'lost' (it froze and waiting was no use) or 'audio' (another
  // track of the same link). Except for 'zap' and 'lost', the current stream stays open
  // until the new one is ready, so a frozen one may still come back.
  function tune({ channel, clientId, reason = 'zap', from = null, sourceId = null, audio = 0, hevc = false }) {
    for (const [id, other] of tunes) if (other.clientId === clientId) cancel(id);
    const current = channel.sources.find(source => source.id === from);
    if (current && reason === 'switch') health.demote(from);
    const isRecovery = reason === 'stalled' || reason === 'lost';
    // Other viewers may keep the frozen stream open: it must not be offered again.
    const frozen = new Set(isRecovery ? [...streams.keys()].filter(token => streams.get(token).viewers.has(clientId)) : []);
    if (reason === 'zap' || reason === 'lost') release(clientId);

    const chosen = sourceId ? channel.sources.filter(source => source.id === sourceId).map(source => (audio ? { ...source, audio } : source)) : health.rank(channel.sources, { hevc });
    // Links that just failed the viewer are only used if nothing else works.
    const isLastResort = source => !sourceId && reason !== 'zap'
      && (source.id === from || health.isDemoted(source.id) || health.isHopeless(source, JUST_FAILED_MS));
    const first = chosen.filter(source => !isLastResort(source));
    const last = chosen.filter(isLastResort);
    // The link that is still open cannot be opened twice.
    const onScreen = [...streams].find(([, playing]) => playing.source.id === from && playing.viewers.has(clientId));
    // Most cuts are brief: reopen the link that was playing alongside the best others.
    if (isRecovery && current && !sourceId && !onScreen) {
      last.splice(last.indexOf(current), 1);
      first.splice(raceWidth - 1, 0, current);
    }
    const order = [...first, ...last];
    const entry = {
      id: `t${Date.now().toString(36)}${++counter}`, channelId: channel.id, clientId,
      status: 'searching', order: order.map(source => source.id), seenAt: Date.now()
    };
    tunes.set(entry.id, entry);

    // Somebody is already watching this channel: share the stream.
    const allowed = new Set(first.map(source => source.id));
    const shared = [...streams].find(([token, playing]) => !frozen.has(token) && allowed.has(playing.source.id)
      && (playing.source.audio || 0) === audio && (playing.info.codec !== 'hevc' || hevc));
    if (shared) {
      complete(entry, shared[0]);
      return describe(entry);
    }

    onActivity();
    const fallback = onScreen ? last.filter(source => source.id !== from) : last;
    entry.race = race(first.length ? [first, fallback] : [fallback], {
      hevc,
      rejectedId: from,
      limit: onScreen ? time.switchLimit : Infinity,
      onDone(winner) {
        onActivity();
        if (!winner) {
          if (onScreen && streams.has(onScreen[0])) complete(entry, onScreen[0]);
          else { entry.status = 'failed'; release(clientId); }
          return;
        }
        // Only now is it certain that the old link did not come back in time.
        if (current && isRecovery && winner.source.id !== from) health.fail(current);
        const token = winner.stream.token;
        streams.set(token, { source: winner.source, stream: winner.stream, info: winner.info, viewers: new Map(), channelId: channel.id });
        winner.onEnd = () => { streams.delete(token); };
        complete(entry, token);
      }
    });
    return describe(entry);
  }

  const janitor = setInterval(() => {
    const now = Date.now();
    for (const [token, playing] of streams) {
      for (const [clientId, seenAt] of playing.viewers) {
        if (now - seenAt > VIEWER_TIMEOUT_MS) playing.viewers.delete(clientId);
      }
      if (!playing.viewers.size) closeStream(token);
    }
    for (const [id, entry] of tunes) {
      if (now - entry.seenAt > (entry.status === 'searching' ? TUNE_ABANDONED_MS : 60000)) cancel(id);
    }
  }, 5000);
  janitor.unref?.();

  return {
    tune,
    cancel,
    release(clientId) {
      for (const [id, entry] of tunes) if (entry.clientId === clientId) cancel(id);
      release(clientId);
    },
    status(tuneId) {
      const entry = tunes.get(tuneId);
      if (!entry) return null;
      entry.seenAt = Date.now();
      return describe(entry);
    },
    // Marks the viewer as present; returns the folder with the HLS files.
    touch(token, clientId) {
      const playing = streams.get(token);
      if (!playing) return null;
      if (clientId) playing.viewers.set(clientId, Date.now());
      return playing.stream.dir;
    },
    race,
    isSearching: () => [...tunes.values()].some(entry => entry.status === 'searching'),
    streamCount: () => streams.size,
    playingSources: () => new Set([...streams.values()].map(playing => playing.source.id)),
    stop() {
      clearInterval(janitor);
      for (const id of [...tunes.keys()]) cancel(id);
      for (const token of [...streams.keys()]) closeStream(token);
    }
  };
}

module.exports = { createTuner };
