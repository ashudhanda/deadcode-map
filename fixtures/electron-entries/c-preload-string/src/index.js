import { BrowserWindow } from 'electron';
export function create() { return new BrowserWindow({ webPreferences: { preload: './src/plugin.js' } }); }
console.log(create);
