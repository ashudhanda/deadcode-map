import { helper } from './b.js';
export function publicFn() { return 1; }
export function deadExport() { return helper() + 2; }
