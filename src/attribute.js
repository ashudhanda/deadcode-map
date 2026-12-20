'use strict';

/**
 * Innermost-containing-range lookup for occurrence attribution
 * (batch 137).
 *
 * Every parser attributes each reference occurrence to the
 * innermost definition whose range contains it. The original code
 * rescanned every definition for every occurrence — O(occurrences
 * x definitions), which is the parse phase's second-largest cost
 * on files with thousands of definitions (a 107 KiB Java file:
 * ~6M iterations).
 *
 * Definition ranges come from syntax-tree nodes, so they nest or
 * are disjoint. When they do, a sweep answers every occurrence in
 * amortized O(1): entries sorted by start, a containment stack,
 * occurrences in ascending order. The sweep verifies nesting as
 * it goes; a single partially-overlapping pair (start inside,
 * end outside) returns null and the caller falls back to the
 * original linear scan, so results are identical either way.
 *
 * Tie rule matches the linear scan exactly: among containing
 * entries the smallest span wins, and equal spans keep the first
 * entry in input order (equal spans that both contain a point
 * and nest are identical ranges, and the stable sort preserves
 * input order among them; the sweep keeps the first of an
 * identical-range run on the stack).
 */

/**
 * @param {Array<{startIndex:number,endIndex:number,ref:*}>} entries
 * @param {number[]} starts occurrence start indexes (any order)
 * @returns {Map<number, *>|null} start -> innermost ref (or null
 *   for top level), or null when the ranges do not nest.
 */
function innermostByStart(entries, starts) {
  const sorted = [...entries].sort(
    (a, b) => a.startIndex - b.startIndex || b.endIndex - a.endIndex,
  );
  const uniqStarts = [...new Set(starts.filter((s) => s >= 0))].sort((a, b) => a - b);
  const best = new Map();
  const stack = [];
  let ei = 0;
  for (const s of uniqStarts) {
    while (ei < sorted.length && sorted[ei].startIndex <= s) {
      const e = sorted[ei];
      ei += 1;
      while (stack.length && e.startIndex >= stack[stack.length - 1].endIndex) stack.pop();
      const top = stack[stack.length - 1];
      if (top && e.endIndex > top.endIndex) return null; // partial overlap: not nesting
      if (!top || e.startIndex !== top.startIndex || e.endIndex !== top.endIndex) stack.push(e);
    }
    while (stack.length && s >= stack[stack.length - 1].endIndex) stack.pop();
    best.set(s, stack.length ? stack[stack.length - 1].ref : null);
  }
  return best;
}

module.exports = { innermostByStart };
