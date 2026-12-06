import { liveHandler } from './routes/live.js';
const app = { get: (path, fn) => fn };
app.get('/live', liveHandler);
