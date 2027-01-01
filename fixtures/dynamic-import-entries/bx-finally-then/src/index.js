export async function main() { return import('../local/plugin.js').finally(() => {}).then((m) => m.default()); }
console.log(main());
