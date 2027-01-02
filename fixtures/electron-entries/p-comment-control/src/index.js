import { app, BrowserWindow } from 'electron';
// preload: path.join(__dirname, 'plugin.js')
function create() { return new BrowserWindow({}); }
app.whenReady().then(create);
