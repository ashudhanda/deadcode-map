// SvelteKit server hooks: the framework calls handle / handleFetch /
// handleError for every request, nothing imports this file. Batch 63:
// deadHelper is planted dead code inside a gated file — it grades
// KEEP with the rest (the accepted routes/ trade-off: the file rule
// plus the pack keep the whole module, so a --fix on this file would
// delete app code if the gate were not there).
export async function handle({ event, resolve }) { return resolve(event); }
export async function handleFetch({ request, fetch }) { return fetch(request); }
export async function handleError({ error }) { console.error(error); }
export function deadHelper() { return 1; }
function deadLocal() { return 2; }
export const deadLocalUsed = deadLocal();
