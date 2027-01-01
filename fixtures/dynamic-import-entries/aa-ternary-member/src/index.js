export async function main() { const p = process.env.X ? (await import('../local/plugin.js')).default : null; return p && p(); }
console.log(main());
