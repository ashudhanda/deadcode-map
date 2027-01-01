export async function main() { const { default: p } = await import('../local/plugin.js'); return p(); }
console.log(main());
