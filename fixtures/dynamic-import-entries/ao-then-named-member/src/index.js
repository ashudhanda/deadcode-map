export async function main() { return import('../local/plugin.js').then((m) => m.extra()); }
console.log(main());
