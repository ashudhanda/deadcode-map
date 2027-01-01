export async function main() { const p = import('../local/plugin.js'); const q = p; return q.then((m) => m.default()); }
console.log(main());
