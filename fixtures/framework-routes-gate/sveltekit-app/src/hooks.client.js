// SvelteKit client hooks: the framework calls handleError and init
// at app startup, nothing imports this file. Batch 63: deadClientHelper
// is planted dead code inside a gated file — it grades KEEP (same
// accepted trade-off as hooks.server.js).
export async function handleError({ error }) { console.error(error); }
export const init = () => { console.log('init'); };
export function deadClientHelper() { return 3; }
