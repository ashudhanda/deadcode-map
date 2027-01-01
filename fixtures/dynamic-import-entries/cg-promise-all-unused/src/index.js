export async function main() { const [m] = await Promise.all([import('../local/plugin.js')]); return 1; }
console.log(main());
