// Live entry point. It imports the live cycle (so that cycle stays
// live) and holds the string 'quoted' (so that cycle is
// string-mentioned, not seeded).
import { laFn } from './live-cyc-a.js';
const ref = 'quoted';
console.log(laFn(), ref);
