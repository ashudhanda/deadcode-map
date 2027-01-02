import { BrowserWindow } from 'electron/main';
import { fileURLToPath } from 'node:url';
export function create() { return new BrowserWindow({ webPreferences: { preload: fileURLToPath(new URL('./plugin.js', import.meta.url)) } }); }
console.log(create);
