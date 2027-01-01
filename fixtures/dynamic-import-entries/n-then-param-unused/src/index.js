export async function main() { return import('../local/plugin.js').then((m) => 1); }
console.log(main());
