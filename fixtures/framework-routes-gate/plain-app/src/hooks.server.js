// Plain-app control for batch 63: the same hooks.server.js shape as
// the SvelteKit app, but this package declares no @sveltejs/kit
// dependency, so it is ordinary code and must surface as SAFE.
export async function handle({ event, resolve }) { return resolve(event); }
export async function handleFetch({ request, fetch }) { return fetch(request); }
export async function handleError({ error }) { console.error(error); }
