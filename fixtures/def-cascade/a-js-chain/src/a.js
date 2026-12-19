import { helper, shared } from './b.js';
export function liveFn() { return shared() + 1; }
export function deadFn() { return helper() + 2; }
function deadLocal() { return helper() + 3; }
