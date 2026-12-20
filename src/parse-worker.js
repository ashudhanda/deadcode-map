'use strict';

/**
 * Worker thread entry point for parallel tree-sitter parsing.
 * Receives batches of { file, ext } tasks and returns serialized parse records.
 */

const fs = require('fs');
const path = require('path');
const { parentPort } = require('worker_threads');
const { parseJsTs } = require('./parse-js');
const { parsePy } = require('./parse-py');
const { parseJava } = require('./parse-java');
const { parseKotlin } = require('./parse-kotlin');
const { parseSvelte } = require('./parse-svelte');
const { parseGjs } = require('./parse-gjs');
const { parseVue } = require('./parse-vue');
const { parseMdx } = require('./parse-mdx');
const { serializeParsed, computeContentHash } = require('./cache');

const JS_EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.mjs', '.cjs']);
const GJS_EXTS = new Set(['.gjs', '.gts']);

function parseOne(file, needHash) {
  const ext = path.extname(file).toLowerCase();
  let src;
  try {
    src = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return { file, skipped: true };
  }
  // The hash only feeds the cache's recordMiss; without a cache
  // session it is computed for nothing (batch 137).
  const contentHash = needHash ? computeContentHash(src) : null;
  const start = Date.now();
  let parsed = null;
  let parseError = null;
  try {
    parsed = ext === '.svelte'
      ? parseSvelte(file, src)
      : ext === '.vue'
        ? parseVue(file, src)
        : ext === '.mdx'
          ? parseMdx(file, src)
        : GJS_EXTS.has(ext)
        ? parseGjs(file, src)
        : JS_EXTS.has(ext)
          ? parseJsTs(file, src, ext)
          : ext === '.java'
            ? parseJava(file, src)
            : (ext === '.kt' || ext === '.kts')
              ? parseKotlin(file, src)
              : parsePy(file, src);
  } catch (_) {
    parsed = null;
    parseError = 'parse failed';
  }
  const elapsedMs = Date.now() - start;
  return {
    file,
    skipped: false,
    src,
    contentHash,
    elapsedMs,
    parsed: serializeParsed(parsed),
    parseError: parseError || (parsed && parsed.hasErrors ? 'parse errors' : null),
  };
}

if (parentPort) {
  parentPort.on('message', (msg) => {
    const results = [];
    for (const file of msg.files || []) {
      results.push(parseOne(file, msg.hash));
    }
    parentPort.postMessage({ id: msg.id, results });
  });
}
