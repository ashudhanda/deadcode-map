export async function main() { const key = 'default'; return (await import('../local/plugin.js'))[key](); }
console.log(main());
