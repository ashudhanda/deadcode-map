import { BrowserWindow } from 'electron';
import { resolve } from 'node:path';
export function create() { return new BrowserWindow({ webPreferences: { preload: resolve(__dirname, 'plugin.js') } }); }
console.log(create);
