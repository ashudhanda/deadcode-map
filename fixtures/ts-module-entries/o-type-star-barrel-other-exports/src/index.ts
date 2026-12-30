import { bar } from './barrel.js';
import type { Foo } from './barrel.js';
const v: Foo = { a: 1 };
console.log(bar, v);
