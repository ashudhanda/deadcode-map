export async function main() { const p = (await import('../local/plugin.js')).default; return p(); }
console.log(main());
