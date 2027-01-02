export function main() { return 1; }
main();
const u = chrome.runtime.getURL('src/plugin.js');
console.log(u);
