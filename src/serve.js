'use strict';

/**
 * `deadcode-map serve` — live map mode.
 *
 * A static HTML map opened in a browser cannot write to the user's
 * filesystem, so in-UI deletion needs a local server. This server binds
 * 127.0.0.1 only (never 0.0.0.0), serves the mind-map UI for one scanned
 * project, and deletes through the same SAFE-only applyFix the CLI
 * --fix uses. Only SAFE findings, only paths inside the scanned root,
 * and the UI confirms before every delete. After a delete the project
 * is re-scanned and the UI refreshes to the new state.
 */

const http = require('http');
const path = require('path');
const { scanAsync } = require('./index');
const { buildMapData, renderHtml } = require('./map');
const { applyFix, isWithinRoot } = require('./fix');

const DEFAULT_PORT = 8123;
const MAX_BODY_BYTES = 64 * 1024;

async function scanState(root, scanOpts) {
  const { graph, findings } = await scanAsync(root, scanOpts);
  return { graph, findings, data: buildMapData(root, graph, findings) };
}

async function handleDelete(root, state, scanOpts, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'expected a JSON object with "id" or "file"', status: 400 };
  }
  let targets = [];
  if (typeof body.id === 'string') {
    const f = state.findings.find((x) => x.id === body.id);
    if (!f) return { error: `no finding with id ${body.id}`, status: 404 };
    if (f.grade !== 'SAFE') {
      return {
        error: `refused: ${f.symbol || f.category} is ${f.grade}, only SAFE findings can be deleted`,
        status: 400,
      };
    }
    targets = [f];
  } else if (typeof body.file === 'string') {
    const abs = path.resolve(root, body.file);
    if (!isWithinRoot(root, abs)) {
      return { error: `refused: ${body.file} is outside the scanned project`, status: 400 };
    }
    targets = state.findings.filter((x) => x.file === body.file && x.grade === 'SAFE');
    if (!targets.length) return { error: `no SAFE findings in ${body.file}`, status: 400 };
  } else {
    return { error: 'expected "id" (one finding) or "file" (all SAFE in one file)', status: 400 };
  }
  // applyFix is the same SAFE-only deleter the CLI --fix uses, with the
  // same root-containment check. The UI confirms before calling here.
  const result = applyFix(root, state.graph, targets, {});
  if (result.appliedCount === 0 && result.deletedFiles.length === 0) {
    return { error: 'nothing was deleted (the finding may already be gone — rescan and retry)', status: 409 };
  }
  const newState = await scanState(root, scanOpts);
  return { state: newState, removed: result.appliedCount, deletedFiles: result.deletedFiles };
}

async function startServe(root, opts) {
  const options = opts || {};
  // Port 0 is a real request (ephemeral port, used by the tests) — only
  // fall back to the default when no port was given at all.
  const port = options.port === undefined || options.port === null ? DEFAULT_PORT : options.port;
  const scanOpts = {
    includeFixtures: Boolean(options.includeFixtures),
    javaSafe: Boolean(options.javaSafe),
  };
  let state = await scanState(root, scanOpts);

  const sendJson = (res, status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };

  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) reject(new Error('request body too large'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/') {
        const html = renderHtml(state.data, { serve: true });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
        res.end(html);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        sendJson(res, 200, { ok: true, data: state.data });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/rescan') {
        state = await scanState(root, scanOpts);
        sendJson(res, 200, { ok: true, data: state.data });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/delete') {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          sendJson(res, 400, { ok: false, error: 'invalid JSON body' });
          return;
        }
        const result = await handleDelete(root, state, scanOpts, body);
        if (result.error) {
          sendJson(res, result.status || 400, { ok: false, error: result.error });
          return;
        }
        state = result.state;
        sendJson(res, 200, {
          ok: true,
          removed: result.removed,
          deletedFiles: result.deletedFiles,
          data: state.data,
        });
        return;
      }
      sendJson(res, 404, { ok: false, error: 'not found' });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: e && e.message ? e.message : String(e) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  return {
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

module.exports = { startServe, DEFAULT_PORT };
