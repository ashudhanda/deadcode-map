import { helper, shared } from './b.js';
export function liveFn() { return shared() + 1; }
function deadLocal() { return helper() + 3; }
