function handler(m) { return m.default(); }
export function main() { return import('../local/plugin.js').then(handler); }
console.log(main());
