export async function main() { return import('../local/plugin.js').then(({ default: p, ...rest }) => p()); }
console.log(main());
