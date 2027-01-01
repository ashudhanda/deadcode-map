export async function main() { const ns = await import('../local/plugin.js'); return ns.default(); }
console.log(main());
