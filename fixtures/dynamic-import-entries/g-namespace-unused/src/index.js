export async function main() { const ns = await import('../local/plugin.js'); return 1; }
console.log(main());
