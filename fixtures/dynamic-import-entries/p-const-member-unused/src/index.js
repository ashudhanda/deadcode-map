export async function main() { const p = (await import('../local/plugin.js')).default; return 1; }
console.log(main());
