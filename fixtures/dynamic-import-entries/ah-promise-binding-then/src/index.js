export async function main() { const p = import('../local/plugin.js'); return p.then((m) => m.default()); }
console.log(main());
