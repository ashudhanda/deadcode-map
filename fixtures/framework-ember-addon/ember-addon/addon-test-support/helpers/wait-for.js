export async function waitFor(fn) { while (!fn()) { await new Promise((r) => setTimeout(r, 10)); } }
