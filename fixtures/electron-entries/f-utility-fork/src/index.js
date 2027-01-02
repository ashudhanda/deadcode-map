import { utilityProcess } from 'electron';
import path from 'node:path';
utilityProcess.fork(path.join(__dirname, 'plugin.js'));
