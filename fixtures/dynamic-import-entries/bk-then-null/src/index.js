export async function main() { return import('../local/plugin.js').then(null, () => null); }
console.log(main());
