import { helper } from './b.js';
export function liveFn() { return 1; }
const boot = helper();
function deadLocal() { return helper() + 3; }
console.log(boot);
