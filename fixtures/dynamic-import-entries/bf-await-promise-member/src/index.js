export async function main() { const p = import('../local/plugin.js'); return (await p).default(); }
console.log(main());
