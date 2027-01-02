const { app, BrowserWindow } = require('electron');
const path = require('node:path');
function create() { return new BrowserWindow({ webPreferences: { preload: path.join(__dirname, 'plugin.js') } }); }
app.whenReady().then(create);
