// Live referrer: names echo.js by path (batch 30 — a bare stem
// string no longer counts as a file reference, so the mention is
// './echo.js', not 'echo').
export function kFn() { const ref = './echo.js'; return ref; }
