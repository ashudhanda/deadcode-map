function register(x) { return x; }
export async function main() { return register(import('../local/plugin.js')); }
console.log(main());
