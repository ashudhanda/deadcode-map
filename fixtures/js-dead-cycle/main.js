// Live entry point. It imports the live cycle (so that cycle stays
// live) and holds the string './quoted.js' (so that cycle is
// string-mentioned by path, not seeded — batch 30: a bare stem string
// no longer counts as a file reference).
import { laFn } from './live-cyc-a.js';
const ref = './quoted.js';
console.log(laFn(), ref);
