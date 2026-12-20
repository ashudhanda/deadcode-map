'use strict';

/**
 * Parallel tree-sitter parsing coordinator backed by Node worker_threads.
 * Automatically falls back to synchronous parsing for small repos or
 * environments where worker_threads cannot spawn.
 *
 * Batch 137: files are dispatched in small batches from a shared
 * queue instead of one static chunk per worker. A worker that
 * finishes early takes the next batch, so a few huge files cannot
 * strand one worker while the others sit idle (the static
 * round-robin split made the slowest chunk the parse phase's wall
 * time). Results are folded into the preparsed map as each batch
 * lands, so deserialisation and cache recording overlap the
 * remaining workers' parsing instead of bursting serially after
 * the last worker finishes. A worker failure retries its batch
 * once on a fresh worker; a second failure abandons the pool and
 * the caller falls back to synchronous parsing, exactly as before.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { deserializeParsed, computeContentHash } = require('./cache');

const MIN_FILES_FOR_POOL = 80;
const MAX_WORKERS = 6;
// Files per dispatch. Small enough that a batch of huge files
// cannot strand a worker for long, large enough that message
// overhead stays negligible next to parsing.
const BATCH_SIZE = 24;

function resolveWorkerCount(fileCount, requested) {
  if (requested === 0 || requested === 1) return 1;
  if (fileCount < MIN_FILES_FOR_POOL) return 1;
  const cpus = (os.cpus() || []).length || 1;
  const auto = Math.max(1, Math.min(cpus - 1, MAX_WORKERS));
  if (typeof requested === 'number' && requested > 1) {
    return Math.min(requested, MAX_WORKERS, fileCount);
  }
  return Math.min(auto, fileCount);
}

/**
 * Parse all code files in `discovery`, hitting `cacheCtx` first when enabled
 * and fanning out remaining cache misses across worker threads.
 * Returns Map<absPath, { parsed, src, parseError }> or null to use sync path.
 */
async function parseFilesParallel(root, discovery, cacheCtx, workerCountOpt) {
  const codeFiles = discovery.codeFiles || [];
  const absRoot = path.resolve(root);
  const preparsed = new Map();
  const toParse = [];
  const hitHashes = new Map(); // abs -> { rel, hash } for cache hits, counted only if the pool engages

  // Resolve cache hits on the main thread first so workers only parse misses.
  // peekHit does NOT touch hit/miss counters: if the pool does not engage,
  // the synchronous path counts them once through its wrapped parsers.
  if (cacheCtx) {
    for (const f of codeFiles) {
      let src;
      try { src = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
      const rel = path.relative(absRoot, f);
      const hash = computeContentHash(src);
      const cached = cacheCtx.peekHit ? cacheCtx.peekHit(rel, hash) : null;
      if (cached) {
        preparsed.set(f, { parsed: cached, src, parseError: cached.hasErrors ? 'parse errors' : null });
        hitHashes.set(f, { rel, hash });
      } else {
        toParse.push(f);
      }
    }
  } else {
    toParse.push(...codeFiles);
  }

  const workerCount = resolveWorkerCount(toParse.length, workerCountOpt);
  if (workerCount <= 1) return null; // let synchronous analyze() handle small sets

  // The pool engages: count the cache hits found above exactly once.
  if (cacheCtx && cacheCtx.lookupHit) {
    for (const { rel, hash } of hitHashes.values()) cacheCtx.lookupHit(rel, hash);
  }

  let Worker;
  try {
    ({ Worker } = require('worker_threads'));
  } catch (_) {
    return null;
  }

  const workerScript = path.join(__dirname, 'parse-worker.js');
  // Workers hash file contents only when a cache session will
  // record the hash; without one the SHA-256 is pure waste.
  const needHash = Boolean(cacheCtx);

  const batches = [];
  for (let i = 0; i < toParse.length; i += BATCH_SIZE) {
    batches.push(toParse.slice(i, i + BATCH_SIZE));
  }

  return new Promise((resolve) => {
    const queue = batches.map((_, i) => i); // batch indexes awaiting dispatch
    const attempts = new Map(); // batch index -> dispatches so far
    const workers = new Set();
    let inFlight = 0;
    let settled = false;

    const settle = (ok) => {
      if (settled) return;
      settled = true;
      for (const w of workers) w.terminate().catch(() => {});
      workers.clear();
      resolve(ok ? preparsed : null);
    };

    const recordResults = (results) => {
      for (const r of results || []) {
        if (r.skipped) continue;
        const parsed = deserializeParsed(r.parsed);
        preparsed.set(r.file, { parsed, src: r.src, parseError: r.parseError });
        if (cacheCtx && cacheCtx.recordMiss) {
          const rel = path.relative(absRoot, r.file);
          cacheCtx.recordMiss(rel, r.contentHash, parsed, r.elapsedMs);
        }
      }
    };

    const dispatch = (worker) => {
      if (settled) return;
      const batchIndex = queue.shift();
      if (batchIndex === undefined) {
        // No work left for this worker: retire it. The pool is done
        // when the queue is empty and no batch is in flight.
        worker._retired = true;
        workers.delete(worker);
        worker.terminate().catch(() => {});
        if (inFlight === 0) settle(true);
        return;
      }
      attempts.set(batchIndex, (attempts.get(batchIndex) || 0) + 1);
      worker._batchIndex = batchIndex;
      inFlight += 1;
      worker.postMessage({ id: batchIndex, files: batches[batchIndex], hash: needHash });
    };

    const onWorkerFailure = (worker) => {
      if (worker._retired || settled) return;
      workers.delete(worker);
      worker.terminate().catch(() => {});
      const batchIndex = worker._batchIndex;
      worker._batchIndex = undefined;
      if (batchIndex !== undefined) {
        inFlight -= 1;
        if ((attempts.get(batchIndex) || 0) < 2) {
          // One retry on a fresh worker; the batch's files were
          // never recorded, so re-parsing them is exact.
          queue.unshift(batchIndex);
          spawn();
          return;
        }
        settle(false); // second failure: abandon the pool, sync fallback
        return;
      }
      if (queue.length && workers.size === 0) spawn();
      else if (inFlight === 0 && queue.length === 0) settle(true);
    };

    const spawn = () => {
      let worker;
      try {
        worker = new Worker(workerScript);
      } catch (_) {
        settle(false);
        return;
      }
      workers.add(worker);
      worker.on('message', (msg) => {
        if (settled) return;
        inFlight -= 1;
        worker._batchIndex = undefined;
        recordResults(msg.results);
        dispatch(worker);
      });
      worker.on('error', () => onWorkerFailure(worker));
      worker.on('exit', (code) => {
        if (code !== 0) onWorkerFailure(worker);
      });
      dispatch(worker);
    };

    const initial = Math.min(workerCount, batches.length);
    for (let i = 0; i < initial; i++) spawn();
  });
}

module.exports = { parseFilesParallel, resolveWorkerCount };
