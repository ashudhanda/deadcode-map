import { entryHelper } from './helper.js';
function deadLocal() { return 9; }
export function boot() { return entryHelper(); }
console.log(boot());
