import { app, BrowserWindow } from 'electron';
const PRELOAD = __dirname + '/plugin.js';
function create() { return new BrowserWindow({ webPreferences: { preload: PRELOAD } }); }
app.whenReady().then(create);
