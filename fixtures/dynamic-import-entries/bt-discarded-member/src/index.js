export async function main() { (await import('../local/plugin.js')).default; return 1; }
console.log(main());
