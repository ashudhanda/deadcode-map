import { liveFn } from './a.js';
const registry = { deadFn: 'deadFn' };
console.log(liveFn(), registry);
