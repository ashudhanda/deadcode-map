export async function main() { const arr = await Promise.all([import('../local/plugin.js')]); return arr[0].default(); }
console.log(main());
