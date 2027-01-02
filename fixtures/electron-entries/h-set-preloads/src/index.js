import { session } from 'electron';
import path from 'node:path';
session.defaultSession.setPreloads([path.join(__dirname, 'plugin.js')]);
