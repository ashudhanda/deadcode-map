// Ember helper: the resolver loads it by lookup name
// (helper:format-date), nothing imports this file. Batch 63:
// deadHelperExport is planted dead code inside a gated file — it
// grades KEEP (same accepted trade-off as the routes/ gate).
export default function formatDate(d) { return String(d); }
export function deadHelperExport() { return 5; }
