// Plain-app control for batch 63: the same instrumentation.server.js
// shape as the SvelteKit app, but this package declares no
// @sveltejs/kit dependency, so it is ordinary code and must surface
// as SAFE.
export async function register() { console.log('register'); }
