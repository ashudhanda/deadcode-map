export async function main() { const ps = Promise.all([import('../local/plugin.js')]); const [m] = await ps; return m.default(); }
console.log(main());
