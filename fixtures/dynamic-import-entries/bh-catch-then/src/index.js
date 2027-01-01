export async function main() { return import('../local/plugin.js').catch(() => null).then((m) => m && m.default()); }
console.log(main());
