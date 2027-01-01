export async function main() { let p; ({ default: p } = await import('../local/plugin.js')); return p(); }
console.log(main());
