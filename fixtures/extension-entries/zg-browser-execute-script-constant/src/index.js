export function main() { return 1; }
main();
const FILES = ['src/plugin.js'];
browser.scripting.executeScript({ files: FILES });
