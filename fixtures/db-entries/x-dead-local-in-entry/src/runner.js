import { entryHelper } from './helper.js';
export function boot() { return entryHelper(); }
console.log(boot());
function deadLocal() { return 0; }
