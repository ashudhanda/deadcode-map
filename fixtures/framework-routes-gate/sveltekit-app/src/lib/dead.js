// Control: dead lib code in a SvelteKit app still surfaces — the pack
// keeps route files only, never src/lib/.
export function neverCalled() { return 1; }
