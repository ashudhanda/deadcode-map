function load() { return import('../local/plugin.js').then((m) => m.default()); }
export function main() { return 1; }
console.log(main());
