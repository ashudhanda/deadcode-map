export async function main() { return import('../local/plugin.js').catch(() => null); }
console.log(main());
