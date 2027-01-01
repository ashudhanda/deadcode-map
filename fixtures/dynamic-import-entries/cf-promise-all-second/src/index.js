export async function main() { const [first, m] = await Promise.all([Promise.resolve(1), import('../local/plugin.js')]); return m.default() + first; }
console.log(main());
