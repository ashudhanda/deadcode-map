export async function main() { return import('../local/plugin.js').then(({ default: p }) => p()); }
console.log(main());
