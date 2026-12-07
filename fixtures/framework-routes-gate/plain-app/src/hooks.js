// Plain-app control for batch 63: the same hooks.js shape as the
// SvelteKit app, but this package declares no @sveltejs/kit
// dependency, so it is ordinary code and must surface as SAFE.
export const reroute = ({ url }) => { return url.pathname; };
