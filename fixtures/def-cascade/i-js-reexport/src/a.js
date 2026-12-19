import { helper } from './b.js';
export function liveFn() { return 1; }
export function deadFn() { return helper() + 2; }
