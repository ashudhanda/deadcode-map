export async function main() { return import('../local/plugin.js').then((m) => m.default()); }
console.log(main());
