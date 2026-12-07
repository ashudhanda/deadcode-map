// SvelteKit 2 param matcher: src/params/slug.js exports match, loaded
// by the framework by path. Batch 63: deadParamHelper is planted dead
// code inside a gated file — it grades KEEP (same accepted trade-off
// as hooks.server.js).
export function match(param) { return /^[a-z]+$/.test(param); }
export function deadParamHelper() { return 5; }
