// Plain-app control for batch 63: the same hooks.client.js shape as
// the SvelteKit app, but this package declares no @sveltejs/kit
// dependency, so it is ordinary code and must surface as SAFE.
export async function handleError({ error }) { console.error(error); }
export const init = () => { console.log('init'); };
