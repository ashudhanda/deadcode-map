export async function main() { const p = import('../local/plugin.js'); const ns = await p; return ns.default(); }
console.log(main());
