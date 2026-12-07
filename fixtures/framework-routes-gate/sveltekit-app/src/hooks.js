// SvelteKit universal hooks: the framework calls reroute and uses
// transport on both server and client, nothing imports this file.
// Batch 63: deadUniversal is planted dead code inside a gated file —
// it grades KEEP (same accepted trade-off as hooks.server.js).
export const reroute = ({ url }) => { return url.pathname; };
export const transport = { encode: (v) => v, decode: (v) => v };
export function deadUniversal() { return 4; }
