const TTL_MS = 120000;
const RANGES = ['all', '1', '2', '3'];

// Splits the visible channel list into thirds so the UI can show matching card numbers.
function sliceRange(channels, range = 'all') {
  if (range === 'all') return channels;
  const part = Number(range);
  const size = Math.ceil(channels.length / 3);
  return channels.slice((part - 1) * size, part * size);
}

function createPeerChecks(probe, clock = Date.now) {
  const results = new Map();
  let job = null;
  let controller = null;
  let jobCounter = 0;
  function snapshot() {
    const now = clock();
    for (const [id, result] of results) {
      if (now - result.checkedAt > 3600000) results.delete(id);
    }
    return { job: job && { ...job }, ttlMs: TTL_MS, results: Object.fromEntries(results) };
  }
  async function run(ids, current) {
    for (const id of ids) {
      if (current.status === 'cancelling') break;
      current.currentId = id;
      current.currentResult = null;
      const cached = results.get(id);
      const cacheTtl = cached?.tier === 'unknown' ? 15000 : TTL_MS;
      const fresh = cached && clock() - cached.checkedAt < cacheTtl;
      if (!fresh) {
        controller = new AbortController();
        let result;
        try {
          result = await probe(id, {
            signal: controller.signal,
            onProgress: progress => { current.currentResult = { ...progress, checkedAt: clock() }; }
          });
        } catch {
          result = controller.signal.aborted ? null : { tier: 'unknown', reason: 'No se pudo comprobar', infrastructureError: 'Error en la comprobación', checkedAt: clock() };
        }
        controller = null;
        if (result) results.set(id, result);
        if (!result && current.status === 'cancelling') break;
      }
      current.completed++;
      if (current.stopOnGreen && results.get(id)?.tier === 'green' && current.status === 'running') {
        current.foundId = id;
        break;
      }
    }
    current.currentId = null;
    current.currentResult = null;
    current.status = current.status === 'cancelling' ? 'cancelled' : current.foundId ? 'found' : 'done';
  }
  return {
    snapshot,
    start(group, subgroup, channels, { range = 'all', stopOnGreen = false } = {}) {
      if (job && ['running', 'cancelling'].includes(job.status)) {
        const error = new Error('Ya hay una comprobación en curso');
        error.status = 409;
        throw error;
      }
      if (!RANGES.includes(range)) { const error = new Error('Rango no válido'); error.status = 400; throw error; }
      const ids = [...new Set(sliceRange(channels, range).map(ch => ch.contentId).filter(id => /^[a-f0-9]{40}$/i.test(id || '')).map(id => id.toLowerCase()))];
      if (!ids.length) { const error = new Error(range === 'all' ? 'El subgrupo no tiene IDs AceStream comprobables' : 'Ese tramo no tiene IDs AceStream comprobables'); error.status = 400; throw error; }
      job = { id: ++jobCounter, group, subgroup, range, stopOnGreen: Boolean(stopOnGreen), foundId: null, total: ids.length, completed: 0, status: 'running', currentId: null, currentResult: null };
      void run(ids, job);
      return snapshot();
    },
    cancel() {
      if (job?.status === 'running') {
        job.status = 'cancelling';
        controller?.abort();
      }
      return snapshot();
    }
  };
}

module.exports = { createPeerChecks, sliceRange };
