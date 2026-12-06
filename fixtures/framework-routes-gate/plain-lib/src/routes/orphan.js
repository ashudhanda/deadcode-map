// A plain lib sharing a monorepo with a SvelteKit app: the sibling's
// @sveltejs/kit must not gate this package's routes/ — genuinely dead.
export function orphanHandler(req, res) { res.send('x'); }
