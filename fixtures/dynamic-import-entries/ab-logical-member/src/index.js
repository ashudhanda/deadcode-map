export async function main() { return [(await import('../local/plugin.js')).default || null]; }
console.log(main());
