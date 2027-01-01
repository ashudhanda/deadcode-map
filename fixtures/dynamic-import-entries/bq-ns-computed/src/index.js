export async function main() { const ns = await import('../local/plugin.js'); const k = 'default'; return ns[k](); }
console.log(main());
