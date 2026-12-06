// Batch 60: a plain helper under routes/ is an ordinary module, not a
// route module — SvelteKit loads only +-prefixed files by path, so this
// file must surface even though it lives under routes/.
export function deadHelper() { return 1; }
export const deadConst = 42;
