export async function main() { return Promise.all([import('../local/plugin.js')]).then(([m]) => m.default()); }
console.log(main());
