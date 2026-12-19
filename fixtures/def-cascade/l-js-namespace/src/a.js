import * as ns from './b.js';
export function liveFn() { return ns.shared() + 1; }
export function deadFn() { return ns.helper() + 2; }
