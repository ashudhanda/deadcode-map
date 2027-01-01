export async function main() { let p; p = (await import('../local/plugin.js')).default; return p(); }
console.log(main());
