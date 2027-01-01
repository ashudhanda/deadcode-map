export async function main() { return { ...(await import('../local/plugin.js')) }; }
console.log(main());
