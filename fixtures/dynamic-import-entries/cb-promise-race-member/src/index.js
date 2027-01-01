export async function main() { return (await Promise.race([import('../local/plugin.js')])).default(); }
console.log(main());
