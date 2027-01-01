export async function main() { return (await import('../local/plugin.js')).extra(); }
console.log(main());
