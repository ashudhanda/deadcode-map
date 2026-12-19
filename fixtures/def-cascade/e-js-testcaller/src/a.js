import { helper } from './b.js';
export function liveFn() { return 1; }
export function testOnlyFn() { return helper() + 2; }
