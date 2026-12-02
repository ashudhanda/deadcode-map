// Live entry point. It imports the live barrel (so that barrel and
// its target stay pinned), but nothing imports the dead barrel.
import { live } from './live-index.js';
console.log(live);
