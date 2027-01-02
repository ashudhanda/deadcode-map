import { session } from 'electron';
import path from 'node:path';
session.defaultSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'plugin.js') });
