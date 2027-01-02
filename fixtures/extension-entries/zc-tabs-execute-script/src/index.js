export function main() { return 1; }
main();
chrome.tabs.executeScript(1, { file: 'src/plugin.js' });
