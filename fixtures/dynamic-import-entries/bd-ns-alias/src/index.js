export async function main() { const ns = await import('../local/plugin.js'); const x = ns; return x.default(); }
console.log(main());
