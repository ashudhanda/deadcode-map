export async function main() { const ns = await import('../local/plugin.js'); return { ...ns }; }
console.log(main());
