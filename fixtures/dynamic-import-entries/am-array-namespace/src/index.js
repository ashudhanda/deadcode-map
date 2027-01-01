export async function main() { const [m] = [await import('../local/plugin.js')]; return m.default(); }
console.log(main());
