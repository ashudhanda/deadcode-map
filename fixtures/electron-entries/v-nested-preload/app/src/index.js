import { app, BrowserWindow } from 'electron';
import path from 'node:path';
function create() { return new BrowserWindow({ webPreferences: { preload: path.join(__dirname, 'plugin.js') } }); }
app.whenReady().then(create);
