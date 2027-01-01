async function load() { return (await import('../local/plugin.js')).default; }
export function main() { return 1; }
console.log(main());
