function register(x) { return x; }
export async function main() { const ns = await import('../local/plugin.js'); return register(ns); }
console.log(main());
