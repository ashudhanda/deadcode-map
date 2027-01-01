export async function main() { return (await import('../local/plugin.js'))?.default(); }
console.log(main());
