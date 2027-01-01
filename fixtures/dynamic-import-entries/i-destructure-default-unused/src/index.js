export async function main() { const { default: p } = await import('../local/plugin.js'); return 1; }
console.log(main());
