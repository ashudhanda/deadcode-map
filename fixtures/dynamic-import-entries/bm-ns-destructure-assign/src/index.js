export async function main() { const ns = await import('../local/plugin.js'); let p; ({ default: p } = ns); return p(); }
console.log(main());
