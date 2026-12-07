// SvelteKit instrumentation: the framework calls register at app
// startup, nothing imports this file. Batch 63: deadInstrHelper is
// planted dead code inside a gated file — it grades KEEP (same
// accepted trade-off as hooks.server.js).
export async function register() { console.log('register'); }
export function deadInstrHelper() { return 6; }
