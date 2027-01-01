export async function main() { if (await import('../local/plugin.js')) return 1; return 0; }
console.log(main());
