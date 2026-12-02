// Dies in iteration 2 (its only importer m.js dies first). Names
// echo.js by path (batch 30) so the evidence-refresh behaviour is
// still exercised: while l.js is alive it is cited, after it dies
// the citation must drop to k.js alone.
export function lFn() { const ref = './echo.js'; return ref; }
