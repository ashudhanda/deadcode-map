export async function main() { return import('../local/plugin.js').then(async (m) => m.default()); }
console.log(main());
