export async function main() { import('../local/plugin.js').catch(() => null); return 1; }
console.log(main());
