export async function main() { const [{ default: p }] = await Promise.all([import('../local/plugin.js')]); return p(); }
console.log(main());
