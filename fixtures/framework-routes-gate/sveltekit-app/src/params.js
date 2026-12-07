// SvelteKit 3 param matchers: a single src/params.js using
// defineParams (export params), loaded by the framework by path.
// Batch 63: deadParamsHelper is planted dead code inside a gated
// file — it grades KEEP (same accepted trade-off as hooks.server.js).
import { defineParams } from '@sveltejs/kit/params';
export const params = defineParams({ integer: (p) => /^\d+$/.test(p) ? Number(p) : undefined });
export function deadParamsHelper() { return 10; }
