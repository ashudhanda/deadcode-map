export async function main() { const p = await import('../local/plugin.js').then((m) => m.default); return 1; }
console.log(main());
