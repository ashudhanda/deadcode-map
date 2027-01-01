export async function main() { const [m] = await Promise.all([import('../local/plugin.js')]); return m.default(); }
console.log(main());
